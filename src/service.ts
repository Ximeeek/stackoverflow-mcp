import { HtmlTransport, type HtmlDocument } from './transport.js';
import { createConfig, type Config } from './config.js';
import { AppError, errorPayload } from './errors.js';
import * as parser from './parser.js';
import { boundedEvidence, contentWindow, itemWindow } from './bounds.js';
import { RESEARCH_GUIDE } from './research.js';
import { DiscoveryClient } from './discovery.js';
import { translateDiscoveryQuery } from './query.js';
import { verifySourceIdentity, sourceDiagnostic } from './identity.js';
import { createHash } from 'node:crypto';

type Input = Record<string, unknown>;
type Data = Record<string, unknown>;
const record = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
const number = (input: Input, key: string, fallback: number) => typeof input[key] === 'number' ? input[key] as number : fallback;
const text = (input: Input, key: string, fallback = '') => typeof input[key] === 'string' ? input[key] as string : fallback;
const array = (value: unknown): Data[] => Array.isArray(value) ? value.map(record) : [];
const ROOT = 'https://stackoverflow.com';
const DISCOVERY_FALLBACK_ERRORS = new Set([
  'CHALLENGE_REQUIRED', 'CHALLENGE_UNRESOLVED', 'RATE_LIMITED', 'NATIVE_SEARCH_COOLDOWN',
  'SOLVER_UNAVAILABLE', 'SOLVER_FAILED', 'SOLVER_INSTALL_FAILED', 'SOLVER_START_FAILED',
  'SOLVER_START_TIMEOUT', 'ACCESS_DENIED', 'TIMEOUT', 'OPERATION_TIMEOUT', 'NETWORK_ERROR',
]);
function url(path: string, query: Record<string, string | number | undefined> = {}) {
  const target = new URL(path, ROOT);
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') target.searchParams.set(key, String(value));
  return target.href;
}
function provenance(doc: HtmlDocument) {
  const { html: _html, ...source } = doc;
  return { ...source, snapshotId: createHash('sha256').update(doc.html).digest('hex'),
    sourceType: 'native_html', untrustedContent: true };
}
function listResult(parsed: unknown, input: Input, preferredKey = 'items') {
  const data = record(parsed);
  const key = [preferredKey, 'items', 'tags', 'comments', 'revisions', 'events', 'entries', 'synonyms'].find(key => Array.isArray(data[key]));
  if (!key) return data;
  const window = itemWindow(data[key] as unknown[], number(input, 'itemOffset', 0), number(input, 'maxItems', 20));
  return { ...data, [key]: window.items, coverage: { ...record(data.coverage), ...window.coverage,
    documentComplete: window.coverage.nextOffset === null, nativePagination: data.pagination ?? null } };
}

export class StackOverflowClient {
  private nativeSearchRestrictedUntil = 0;
  constructor(readonly config: Config = createConfig(), readonly transport: HtmlTransport = new HtmlTransport(config),
    readonly discovery: DiscoveryClient = new DiscoveryClient(config)) {}

  async execute(name: string, input: Input = {}, signal?: AbortSignal): Promise<unknown> {
    try { return await this.dispatch(name,input,signal); }
    catch(error) {
      if (error instanceof parser.SourceParseError || error instanceof AppError && ['SOURCE_MISMATCH', 'PARSE_ERROR'].includes(error.code)) this.transport.clearCache();
      throw error;
    }
  }

  private async dispatch(name: string, input: Input, signal?: AbortSignal): Promise<unknown> {
    if (name === 'source_status') return {
      name: 'stackoverflow-mcp', version: '1.0.2', networkTested: false, transport: this.transport.status(), discovery: this.discovery.status(),
      access: 'Public HTML with unattended helper recovery; explicitly labeled official API question-discovery fallback.',
      nativeSearchRetryAfterMs: Math.max(0,this.nativeSearchRestrictedUntil-Date.now()),
      hub: { id: 'stackoverflow', manifestSchema: 1, catalogAdmissionRequired: false,
        auditedHubRevision: '6d0af3bd727baf08985c11c20369bb96219b936b' },
    };
    if (name === 'research_guide') return { guide: RESEARCH_GUIDE, networkTested: false };
    if (name === 'prepare_access') return { access: await this.transport.prepareAccess(signal), networkTested: true };
    if (name === 'clear_cache') return { cleared: this.transport.clearCache(), networkTested: false };

    // The same deadline covers composite reads, not a fresh timeout per subrequest.
    const timeout = AbortSignal.timeout(this.config.operationTimeoutMs);
    const operationSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const fresh = input.fresh === true;
    let lastDocument: HtmlDocument | undefined;
    const get = async (target: string) => {
      const document = await this.transport.get(target, { fresh, signal: operationSignal });
      lastDocument = document;
      return document;
    };
    const maximum = number(input, 'maxContentChars', 6000);
    const offset = number(input, 'contentOffset', 0);
    const finish = (data: unknown, doc: HtmlDocument) => ({ ...record(boundedEvidence(data, maximum, offset)), source: provenance(doc) });
    const question = async (id: number, page = 1) => {
      const doc = await get(url(`/questions/${id}`, { answertab: text(input, 'sort', 'score'), page, pagesize: 10 }));
      const data = parser.parseQuestion(doc.html, doc.sourceUrl);
      verifySourceIdentity(doc, 'question', id, data);
      return { doc, data };
    };

    try { switch (name) {
      case 'stackoverflow_status': {
        const doc = await get(url('/tags'));
        const data = parser.parseTags(doc.html, doc.sourceUrl);
        return { ready: true, checkedSurface: 'native_tags', sample: array(data.items).slice(0, 1),
          note: 'Tag directory access is verified. Question and search routes have independent access controls.', source: provenance(doc) };
      }
      case 'search': {
        try {
          if (this.nativeSearchRestrictedUntil > Date.now()) throw new AppError('NATIVE_SEARCH_COOLDOWN', 'Native search recently required upstream verification.');
          const doc = await this.transport.get(url('/search', { q: text(input, 'query'),
            tab: text(input, 'sort', 'Relevance') === 'Relevance' ? undefined : text(input, 'sort'),
            page: number(input, 'page', 1) === 1 ? undefined : number(input, 'page', 1) }),
          { fresh, signal: operationSignal, timeoutMs: Math.min(45_000, this.config.operationTimeoutMs) });
          lastDocument = doc;
          return finish({ ...listResult(parser.parseSearch(doc.html, doc.sourceUrl), input), method: 'native_html_search' }, doc);
        } catch (error) {
          if (operationSignal.aborted || !(error instanceof AppError) || !DISCOVERY_FALLBACK_ERRORS.has(error.code)) throw error;
          if (error.code !== 'NATIVE_SEARCH_COOLDOWN') this.nativeSearchRestrictedUntil = Date.now()+300_000;
          const query = text(input, 'query');
          const translated = translateDiscoveryQuery(query);
          if (!translated) throw new AppError('NATIVE_SEARCH_RESTRICTED',
            'Native search requires upstream verification and this query has operators that cannot be translated faithfully. Use api_search with its explicit supported filters, or native tag/user listings.', { nativeErrorCode: error.code });
          const sorts = { Relevance:'relevance', Newest:'creation', Active:'activity', Votes:'votes' } as const;
          const data = await this.discovery.search({ ...translated, tagged:translated.tagged.length ? translated.tagged : undefined, sort: sorts[text(input, 'sort', 'Relevance') as keyof typeof sorts],
            page: number(input, 'page', 1), pageSize: 50 }, operationSignal);
          return { ...record(boundedEvidence(listResult(data, input), maximum, offset)), method:'official_api_discovery_fallback',
            requestedNativeQuery:query, nativeSearchFailure:{code:error.code}, queryTranslation:{...translated,nativeSearchSemanticsEquivalent:false},
            note:'These are official API question-discovery results. Native search may also return answers and use different full-text matching. Original-content reads remain HTML.' };
        }
      }
      case 'api_search': {
        const data = await this.discovery.search({ query:text(input, 'query') || undefined, tagged:input.tagged as string[] | undefined,
          title:text(input, 'title') || undefined, sort:text(input, 'sort', 'relevance') as 'relevance'|'activity'|'votes'|'creation',
          page:number(input, 'page', 1),pageSize:50,accepted:typeof input.accepted === 'boolean' ? input.accepted : undefined,
          answers:typeof input.minimumAnswers === 'number' ? input.minimumAnswers : undefined,
          minScore:typeof input.minScore === 'number' ? input.minScore : undefined,
          fromDate:text(input,'fromDate') || undefined,toDate:text(input,'toDate') || undefined }, operationSignal);
        return { ...record(boundedEvidence(listResult(data,input), maximum, offset)), method:'official_api_discovery' };
      }
      case 'list_questions': {
        const tag = text(input, 'tag');
        const tab = input.unanswered === true ? 'Unanswered' : text(input, 'sort', 'Newest');
        try {
          const doc = await this.transport.get(url(tag ? `/questions/tagged/${encodeURIComponent(tag)}` : '/questions', {
            tab, page: number(input, 'page', 1) === 1 ? undefined : number(input, 'page', 1) }),{fresh,signal:operationSignal,timeoutMs:Math.min(45_000,this.config.operationTimeoutMs)});
          lastDocument = doc;
          return finish({ ...listResult(parser.parseSearch(doc.html, doc.sourceUrl), input),method:'native_html_listing',
            filters: { tag: tag || null, tab },
            unansweredMeaning: input.unanswered === true ? 'Native unanswered tab: no accepted or positively scored answer; some questions can have answers.' : null }, doc);
        } catch(error) {
          if (operationSignal.aborted || !(error instanceof AppError) || !DISCOVERY_FALLBACK_ERRORS.has(error.code)) throw error;
          const data=await this.discovery.search({tagged:tag?[tag]:undefined,sort:tab==='Votes'?'votes':tab==='Active'?'activity':'creation',
            page:number(input,'page',1),pageSize:50,accepted:input.unanswered===true?false:undefined},operationSignal);
          return {...record(boundedEvidence(listResult(data,input),maximum,offset)),method:'official_api_listing_fallback',nativeListingFailure:{code:error.code},
            requestedFilters:{tag:tag||null,tab},nativeSemanticsEquivalent:false,
            unansweredMeaning:input.unanswered===true?'Fallback API filter means no ACCEPTED answer; this differs from the native unanswered tab.':null};
        }
      }
      case 'get_question': {
        const { doc, data } = await question(number(input, 'questionId', 0), number(input, 'page', 1));
        const answers = data.answers.slice(0, number(input, 'answerLimit', 3));
        return finish({ ...data, answers, coverage: {
          returnedAnswers: answers.length, answersInDocument: data.answers.length,
          reportedAnswerCount: data.reportedAnswerCount, omittedAnswersInDocument: data.answers.length - answers.length,
          nextAnswerOffset: answers.length < data.answers.length ? answers.length : null,
          nextPage: data.pagination.nextPage, completeDiscussion: false,
          comments: 'Only visible inline comments; get_comments retrieves the public post comment endpoint.',
          recovery: 'Use get_answers with the same page and itemOffset, or follow nextPage.' } }, doc);
      }
      case 'get_answers': {
        const { doc, data } = await question(number(input, 'questionId', 0), number(input, 'page', 1));
        return finish({ questionId: data.question.id, reportedAnswerCount: data.reportedAnswerCount, pagination: data.pagination,
          ...itemWindow(data.answers, number(input, 'itemOffset', 0), number(input, 'maxItems', 5)) }, doc);
      }
      case 'get_answer': {
        const answerId = number(input, 'answerId', 0);
        const doc = await get(url(`/a/${answerId}`));
        const data = parser.parseQuestion(doc.html, doc.sourceUrl);
        verifySourceIdentity(doc, 'answer', answerId, data);
        const answer = data.answers.find(post => post.id === answerId);
        if (!answer) throw new AppError('NOT_FOUND', 'The exact answer is not visible on the returned public page; it may be unavailable or omitted by upstream pagination.');
        return finish({ answer, question: { id: data.question.id, title: record(data.question).title, url: data.question.url } }, doc);
      }
      case 'read_questions': {
        const ids = input.questionIds as number[];
        const results: unknown[] = [];
        for (const id of ids) {
          try {
            const { doc, data } = await question(id);
            results.push({ questionId: id, ...finish({ question: data.question, answers: data.answers.slice(0, 2),
              coverage: { returnedAnswers: Math.min(2, data.answers.length), reportedAnswerCount: data.reportedAnswerCount, completeDiscussion: false } }, doc) });
          } catch (error) {
            if (error instanceof parser.SourceParseError || error instanceof AppError && error.code === 'SOURCE_MISMATCH') this.transport.clearCache();
            const diagnostic = error instanceof parser.SourceParseError && lastDocument
              ? new AppError('PARSE_ERROR', 'The source HTML did not contain the expected structure.', sourceDiagnostic(lastDocument)) : error;
            results.push({ questionId: id, ...errorPayload(diagnostic) });
          }
          if (operationSignal.aborted) break;
        }
        return { results, coverage: { requested: ids.length, attempted: results.length, unvisitedQuestionIds: ids.slice(results.length), atomicSnapshot: false } };
      }
      case 'get_comments':
      case 'get_comment': {
        const postId = number(input, 'postId', 0);
        const doc = await get(url(`/posts/${postId}/comments`, { includeDeleted: 'false' }));
        const parsed = record(parser.parseComments(doc.html, doc.sourceUrl));
        verifySourceIdentity(doc, 'comments', postId, parsed);
        if (name === 'get_comment') {
          const comment = array(parsed.comments ?? parsed.items).find(item => item.id === input.commentId);
          if (!comment) throw new AppError('NOT_FOUND', 'The comment is not visible in the returned public comment list; this does not prove deletion.');
          return finish({ postId, comment }, doc);
        }
        return finish({ postId, ...listResult(parsed, input, 'comments'), availableCount: parsed.returnedCount,
          returnedCountMeaning: 'Source-fragment count before local item slicing; coverage.returned is the returned window count.' }, doc);
      }
      case 'get_related_questions': {
        const { doc, data } = await question(number(input, 'questionId', 0));
        return finish({ questionId: input.questionId, ...itemWindow(data.related, number(input, 'itemOffset', 0), number(input, 'maxItems', 20)),
          sidebarPresent: data.sidebarPresence.related,
          relationship: 'Visible native related sidebar only; an absent or empty sidebar does not establish that no related questions exist.' }, doc);
      }
      case 'get_linked_questions': {
        const questionId = number(input, 'questionId', 0);
        const page = number(input, 'page', 1);
        try {
          const doc = await this.transport.get(url(`/questions/linked/${questionId}`, { page, sort: 'votes' }),
            { fresh, signal: operationSignal, timeoutMs: Math.min(45_000, this.config.operationTimeoutMs) });
          lastDocument = doc;
          const parsed = parser.parseRelated(doc.html, doc.sourceUrl, 'linked');
          verifySourceIdentity(doc, 'linked', questionId, parsed);
          return finish({ ...listResult(parsed, input), method: 'native_html_linked' }, doc);
        } catch (error) {
          if (operationSignal.aborted || !(error instanceof AppError) || !DISCOVERY_FALLBACK_ERRORS.has(error.code)) throw error;
          const data = await this.discovery.linked(questionId, page, 50, operationSignal);
          return { ...record(boundedEvidence(listResult(data, input), maximum, offset)), questionId,
            method: 'official_api_linked_fallback', nativeListingFailure: { code: error.code },
            relationship: 'Official API linked-question discovery; native listing equivalence is not established.',
            nativeSemanticsEquivalent: false };
        }
      }
      case 'get_post_revisions': {
        const doc = await get(url(`/posts/${number(input, 'postId', 0)}/revisions`, { page: number(input, 'page', 1) }));
        const parsed = parser.parseRevisions(doc.html, doc.sourceUrl);
        verifySourceIdentity(doc, 'revisions', number(input, 'postId', 0), parsed);
        return finish(listResult(parsed, input, 'revisions'), doc);
      }
      case 'get_revision': {
        const doc = await get(url(`/revisions/${text(input, 'revisionId')}/view-source`));
        const parsed = parser.parseRevision(doc.html, doc.sourceUrl);
        verifySourceIdentity(doc, 'revision', text(input, 'revisionId'), parsed);
        return finish(parsed, doc);
      }
      case 'get_post_timeline': {
        const doc = await get(url(`/posts/${number(input, 'postId', 0)}/timeline`));
        const parsed = parser.parseTimeline(doc.html, doc.sourceUrl);
        verifySourceIdentity(doc, 'timeline', number(input, 'postId', 0), parsed);
        return finish(listResult(parsed, input, 'events'), doc);
      }
      case 'list_tags': {
        const query = text(input, 'query');
        const sort = text(input, 'sort', 'popular');
        if (query) {
          const data = await this.discovery.tags(query, sort as 'popular' | 'name' | 'new', number(input, 'page', 1), 50, operationSignal);
          return { ...record(boundedEvidence(listResult(data, input, 'tags'), maximum, offset)),
            method: 'official_api_tag_filter', filters: { query, sort }, nativeSemanticsEquivalent: false,
            filterAssurance: 'official_api_inname',
            note: 'Filtered tag discovery uses the official API inname filter. API metadata does not include native directory excerpts. Follow nextPage for another API page.' };
        }
        const doc = await get(url('/tags', { tab: sort, page: number(input, 'page', 1), pagesize: 50 }));
        const parsed = parser.parseTags(doc.html, doc.sourceUrl);
        return finish({ ...listResult(parsed, input, 'tags'), filters: { query, sort },
          method: 'native_html_tag_listing', filterAssurance: 'not_requested' }, doc);
      }
      case 'get_tag_info': {
        const doc = await get(url(`/tags/${encodeURIComponent(text(input, 'tag'))}/info`));
        return finish(parser.parseTagInfo(doc.html, doc.sourceUrl), doc);
      }
      case 'get_tag_synonyms': {
        const doc = await get(url(`/tags/${encodeURIComponent(text(input, 'tag'))}/synonyms`, { page: number(input, 'page', 1) }));
        return finish(listResult(parser.parseSynonyms(doc.html, doc.sourceUrl), input, 'synonyms'), doc);
      }
      case 'get_user': {
        const doc = await get(url(`/users/${number(input, 'userId', 0)}`, { tab: 'profile' }));
        const data = record(parser.parseUser(doc.html, doc.sourceUrl));
        verifySourceIdentity(doc, 'user', number(input, 'userId', 0), data);
        return finish(data, doc);
      }
      case 'get_user_posts': {
        const doc = await get(url(`/users/${number(input, 'userId', 0)}`, { tab: text(input, 'kind', 'answers'), sort: text(input, 'sort', 'votes'), page: number(input, 'page', 1) }));
        const parsed = parser.parseSearch(doc.html, doc.sourceUrl);
        verifySourceIdentity(doc, 'user_posts', number(input, 'userId', 0), parsed);
        return finish(listResult(parsed, input), doc);
      }
      case 'get_feed': {
        const kind = text(input, 'kind', 'recent');
        if (kind === 'question' && !input.questionId) throw new AppError('INVALID_INPUT', 'questionId is required for a question feed.');
        if (kind === 'tag' && !input.tag) throw new AppError('INVALID_INPUT', 'tag is required for a tag feed.');
        const path = kind === 'question' ? `/feeds/question/${number(input, 'questionId', 0)}` : kind === 'tag' ? `/feeds/tag/${encodeURIComponent(text(input, 'tag'))}` : '/feeds';
        const doc = await get(url(path));
        const parsed = parser.parseFeed(doc.html, doc.sourceUrl);
        verifySourceIdentity(doc, 'feed', path, parsed);
        const result = finish(listResult(parsed, input, 'entries'), doc);
        return { ...result, source: { ...result.source, sourceType: 'native_atom' }, coverageNote: 'A bounded upstream recent-activity window; missing entries do not prove absence.' };
      }
      case 'extract_code':
      case 'extract_references': {
        const postId = number(input, 'postId', 0);
        const doc = await get(url(text(input, 'kind', 'question') === 'answer' ? `/a/${postId}` : `/questions/${postId}`));
        const data = parser.parseQuestion(doc.html, doc.sourceUrl);
        verifySourceIdentity(doc, text(input, 'kind', 'question') === 'answer' ? 'answer' : 'question', postId, data);
        const post = text(input, 'kind', 'question') === 'answer' ? data.answers.find(item => item.id === postId) : data.question;
        if (!post || post.id !== postId) throw new AppError('NOT_FOUND', 'The exact post is not visible on the returned public page.');
        const key = name === 'extract_code' ? 'codeBlocks' : 'references';
        const items = array(record(post)[key]);
        const window = itemWindow(items, number(input, 'itemOffset', 0), number(input, 'maxItems', 10));
        const selected = window.items.map((item, i) => {
          const raw = item.code ?? item.content ?? item.text;
          const field = typeof item.code === 'string' ? 'code' : typeof item.content === 'string' ? 'content' : 'text';
          if (typeof raw !== 'string') return { index: window.coverage.offset + i, ...item };
          const fragment = contentWindow(raw, offset, maximum);
          return { index: window.coverage.offset + i, ...item, [field]: fragment.content, contentCoverage: fragment.contentCoverage };
        });
        return { postId, postUrl: post.url, author: post.author, license: post.license, items: selected, coverage: window.coverage,
          source: provenance(doc), inert: true };
      }
      default: throw new AppError('UNKNOWN_TOOL', 'Unknown Stack Overflow tool.');
    } } catch (error) {
      if (error instanceof parser.SourceParseError && lastDocument) {
        throw new AppError('PARSE_ERROR', 'The source HTML did not contain the expected structure.', sourceDiagnostic(lastDocument));
      }
      throw error;
    }
  }

  async close() { await Promise.all([this.transport.close(),this.discovery.close()]); }
}
