import { load, type CheerioAPI } from 'cheerio';
import { extractContent, referenceUrl, type CodeBlock, type Reference } from './content.js';

type NodeSet = ReturnType<CheerioAPI>;
export class SourceParseError extends Error {
  readonly code = 'PARSE_ERROR';
  constructor(surface: string) { super(`The source did not contain the expected ${surface} structure.`); this.name = 'SourceParseError'; }
}
export interface Author { id: number | null; name: string; url: string | null }
export interface License { name: string | null; url: string | null; source: 'post' | 'feed' | 'unknown' }
export interface Pagination { page: number; nextPage: number | null; nextUrl: string | null; anomalies?: string[] }
export interface Post {
  id: number; kind: 'question' | 'answer'; questionId: number; url: string;
  title?: string; author: Author | null; score: number | null; accepted: boolean;
  scoreRaw: string | null; scoreApproximate: boolean;
  createdAt: string | null; createdAtRaw: string | null; editedAt: string | null; editedAtRaw: string | null;
  license: License; content: string; codeBlocks: CodeBlock[]; references: Reference[];
  comments: Comment[]; commentsComplete: boolean; tags?: string[];
}
export interface Comment {
  id: number; postId: number | null; url: string; author: Author | null;
  parentCommentId: number | null;
  score: number | null; content: string; createdAt: string | null; createdAtRaw: string | null; license: License;
}
export interface SearchItem {
  id: number; kind: 'question' | 'answer'; questionId: number; answerId: number | null;
  url: string; title: string; excerpt: string; score: number | null; answerCount: number | null;
  accepted: boolean; views: number | null; tags: string[]; author: Author | null;
  createdAt: string | null; createdAtRaw: string | null;
  activityAt: string | null; activityAtRaw: string | null; activityKind: string | null;
  authorRole: 'post_author' | 'activity_actor' | 'unknown'; scoreRaw: string | null; scoreApproximate: boolean;
  viewsRaw: string | null; viewsApproximate: boolean; answerCountRaw: string | null; answerCountApproximate: boolean;
}

const clean = (text: string | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
const number = (value: string | undefined): number | null => {
  if (!value) return null;
  const m = value.replace(/,/g, '').match(/-?\d+(?:\.\d+)?\s*[kmb]?/i);
  if (!m) return null;
  const n = Number.parseFloat(m[0]);
  const suffix = m[0].trim().at(-1)?.toLowerCase();
  const mult = suffix === 'k' ? 1e3 : suffix === 'm' ? 1e6 : suffix === 'b' ? 1e9 : 1;
  return Number.isFinite(n) ? Math.round(n * mult) : null;
};
const idFrom = (value: string | undefined) => {
  const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const approximate = (value: string | undefined) => !!value && /\d(?:\.\d+)?\s*[kmb]\b|~|\b(?:about|approximately|estimated)\b/i.test(value);
const date = (value: string | undefined) => {
  const raw = value?.trim() || null;
  if (!raw) return { raw: null, iso: null };
  const t = raw.split(', License:')[0]!.replace(' ', 'T').replace(/\s+(\+\d\d:\d\d)$/, '$1').replace(/Z\+00:00$/, 'Z');
  const n = Date.parse(t);
  return { raw, iso: /(?:Z|[+-]\d\d:\d\d)$/.test(t) && Number.isFinite(n) ? new Date(n).toISOString() : null };
};

function document(html: string, surface: string): CheerioAPI {
  const $ = load(html);
  const title = $('head > title').first().text();
  // Source examples may discuss Cloudflare or contain its rendered form names.
  // A code/body example is not the site's access interstitial.
  const challengeNode = $('#challenge-running,#challenge-form,#cf-challenge-running,.g-recaptcha')
    .filter((_i, el) => !$(el).closest('.js-post-body,.post-text,pre,code').length).length;
  if (/^\s*(?:Just a moment(?:\.{3}|…)?|Attention Required!?\s*(?:\|\s*Cloudflare)?|Human verification|Access Denied)\s*$/i.test(title)
    || challengeNode) throw new SourceParseError(`${surface} (verification page)`);
  return $;
}

function internal(value: string | undefined, base: string): string | null {
  const u = referenceUrl(value, base);
  if (!u) return null;
  const parsed = new URL(u);
  if (parsed.hostname !== 'stackoverflow.com') return null;
  parsed.search = ''; parsed.hash = '';
  return parsed.href;
}

function canonical($: CheerioAPI, url: string) {
  return internal($('link[rel="canonical"]').attr('href'), url) ?? url;
}

function author($: CheerioAPI, root: NodeSet, url: string): Author | null {
  const a = root.find('.s-user-card--link a[href*="/users/"],a.s-user-card--link[href*="/users/"],.user-details a[href*="/users/"],a.comment-user[href*="/users/"]').last();
  const name = clean(a.find('[itemprop="name"]').text() || a.text());
  if (a.length && name) {
    return { id: idFrom(a.attr('data-user-id')) ?? idFrom(a.attr('href')?.match(/\/users\/(\d+)/)?.[1]), name, url: internal(a.attr('href'), url) };
  }
  const fallbackNode = root.find('.user-details,[itemprop="author"] [itemprop="name"],.comment-user').last().clone();
  fallbackNode.find('.-flair,.reputation-score,.badgecount,.v-visible-sr,.s-user-card--awards').remove();
  const fallback = clean(fallbackNode.attr('content') ?? fallbackNode.text());
  return fallback ? { id: null, name: fallback, url: null } : null;
}

function license(root: NodeSet, source: License['source'] = 'post'): License {
  const text = root.attr('data-se-share-sheet-license-name') ?? root.find('[data-license]').first().attr('data-license') ?? root.attr('data-license')
    ?? root.find('[title*="License:"]').first().attr('title')?.split('License:')[1]?.trim();
  const version = text?.match(/CC BY-SA\s+(\d\.\d)/i)?.[1];
  return { name: text ? clean(text) : null, url: version ? `https://creativecommons.org/licenses/by-sa/${version}/` : null, source: text ? source : 'unknown' };
}

export function pagination($: CheerioAPI, url: string): Pagination {
  const u = new URL(url);
  const page = idFrom(u.searchParams.get('page') ?? undefined) ?? 1;
  const links = $('.s-pagination a[rel="next"],.pager a[rel="next"],a.s-pagination--item[title*="next"],.pager a[title*="next"]');
  const anomalies: string[] = [];
  const forward = (href: string | null) => {
    if (!href) return null;
    const target = new URL(href);
    if (target.origin !== u.origin) return null;
    const nextPage = idFrom(target.searchParams.get('page') ?? undefined);
    if (!nextPage || nextPage <= page) {
      if (!anomalies.includes('The source next-page link does not advance the page number.')) anomalies.push('The source next-page link does not advance the page number.');
      return null;
    }
    return href;
  };
  let nextUrl: string | null = null;
  for (const el of links.toArray()) {
    const href = forward(referenceUrl($(el).attr('href'), url));
    if (href) { nextUrl = href; break; }
  }
  if (!nextUrl) {
    const a = $('.s-pagination a,.pager a').filter((_i, e) => /^next$/i.test(clean($(e).text()))).first();
    nextUrl = forward(referenceUrl(a.attr('href'), url));
  }
  return { page, nextPage: nextUrl ? idFrom(new URL(nextUrl).searchParams.get('page') ?? undefined) : null, nextUrl,
    ...(anomalies.length ? { anomalies } : {}) };
}

function searchItems($: CheerioAPI, url: string): SearchItem[] {
  return $('.s-post-summary').toArray().map(el => {
    const root = $(el);
    const link = root.find('.s-post-summary--content-title a[href*="/questions/"],h3 a.question-hyperlink,h3 a.answer-hyperlink').first();
    const href = referenceUrl(link.attr('href'), url);
    const qid = idFrom(href?.match(/\/questions\/(\d+)/)?.[1]);
    const pid = idFrom(root.attr('data-post-id')) ?? qid;
    if (!href || !qid || !pid || new URL(href).hostname !== 'stackoverflow.com') throw new SourceParseError('search result citation');
    const kind = root.attr('data-post-type-id') === '2' || link.hasClass('answer-hyperlink') ? 'answer' as const : 'question' as const;
    const scoreEl = root.find('.s-post-summary--stats-item').filter((_i, e) => /votes|score/i.test($(e).text() + ($(e).attr('title') ?? ''))).first();
    const answerEl = root.find('.s-post-summary--stats-item').filter((_i, e) => /answers?/i.test($(e).text())).first();
    const viewEl = root.find('.s-post-summary--stats-item').filter((_i, e) => /views/i.test($(e).text())).first();
    const scoreRaw = clean(scoreEl.attr('title') || scoreEl.find('.s-post-summary--stats-item-number').text() || scoreEl.text()) || null;
    const answerCountRaw = kind === 'question' ? clean(answerEl.find('.s-post-summary--stats-item-number').text() || answerEl.text()) || null : null;
    const viewsRaw = clean(viewEl.attr('title') || viewEl.find('.s-post-summary--stats-item-number').text() || viewEl.text()) || null;
    const d = date(root.find('time .relativetime,time[datetime],.user-action-time .relativetime').last().attr('title') ?? root.find('time[datetime]').last().attr('datetime'));
    const activityKind = clean(root.find('.s-user-card--time,.user-action-time').first().text()).match(/^(asked|answered|modified|edited|active|bumped|updated)/i)?.[1]?.toLowerCase() ?? null;
    const created = activityKind === 'asked' || activityKind === 'answered';
    return {
      id: pid, kind, questionId: qid, answerId: kind === 'answer' ? pid : null,
      url: `https://stackoverflow.com/${kind === 'answer' ? 'a' : 'q'}/${pid}`,
      title: clean(link.text()), excerpt: clean(root.find('.s-post-summary--content-excerpt').text()),
      score: number(scoreRaw ?? undefined), scoreRaw, scoreApproximate: approximate(scoreRaw ?? undefined),
      answerCount: number(answerCountRaw ?? undefined), answerCountRaw, answerCountApproximate: approximate(answerCountRaw ?? undefined),
      accepted: root.find('.has-accepted-answer,.accepted-answer').length > 0,
      views: number(viewsRaw ?? undefined), viewsRaw, viewsApproximate: approximate(viewsRaw ?? undefined),
      tags: root.find('.post-tag').toArray().map(e => clean($(e).text())), author: author($, root, url), createdAt: created ? d.iso : null, createdAtRaw: created ? d.raw : null,
      activityAt: d.iso, activityAtRaw: d.raw, activityKind, authorRole: created ? 'post_author' : activityKind ? 'activity_actor' : 'unknown',
    };
  });
}

export function parseSearch(html: string, url: string) {
  const $ = document(html, 'search/list');
  const items = searchItems($, url);
  const listing = $('#mainbar,#mainbar-full,#questions,#search-results').clone();
  listing.find('.s-post-summary,.s-card,.js-about-me-content,#about-me,#sidebar,.s-pagination,.pager,h1,script,style').remove();
  const text = clean(listing.text());
  const count = listing.find('div,span,h2').addBack().filter((_i, el) => /^(?:~\s*)?[\d,]+\s+(?:results|questions)$/i.test(clean($(el).text()))).last();
  const totalMatch = clean(count.text()).match(/([\d,]+)\s+(?:results|questions)/i);
  const total = totalMatch ? number(totalMatch[1]) : null;
  const userListing = new URL(url).pathname.startsWith('/users/');
  const userEmptyPanel = listing.find('#user-tab-answers,#user-tab-questions,.s-empty-state,.js-empty-state').text();
  const userZeroCount = listing.find('.fs-body3,.fs-title,h2').filter((_i, el) => /^0 (?:answers|questions)$/i.test(clean($(el).text()))).length > 0;
  const emptyConfirmed = !items.length && (userListing
    ? userZeroCount || /This user (?:has not|hasn.t) (?:asked|answered) any questions|No (?:answers|questions|posts)|0 (?:answers|questions)/i.test(clean(userEmptyPanel))
    : /We (?:couldn.t|could not) find|No (?:results|questions|posts)(?:\s|[.!]|$)|There are no (?:results|questions|posts)|0 (?:results|questions)/i.test(text));
  if (!items.length && !emptyConfirmed) throw new SourceParseError('search/list results');
  const userId = userListing ? idFrom($('.user-show-new [data-user-id].fs-headline1,.user-show-new [data-user-id].fs-headline2,.user-card-name[data-user-id]').first().attr('data-user-id')) : null;
  return { items, pagination: pagination($, url), total, totalRaw: clean(count.text()) || null, totalApproximate: approximate(count.text()), emptyConfirmed, userId };
}

function comments($: CheerioAPI, root: NodeSet, url: string, defaultPostId: number | null): Comment[] {
  return root.find('li.comment[data-comment-id],li.comment[id^="comment-"],[itemprop="comment"][id^="follow-up-"]').toArray().map(el => {
    const node = $(el);
    const own = node.clone(); own.find('[itemprop="comment"]').remove();
    const id = idFrom(node.attr('data-comment-id') ?? node.attr('id')?.replace(/^(comment-|follow-up-)/, ''));
    if (!id) throw new SourceParseError('comment identifier');
    const linkedPostId = idFrom(own.find('.comment-link[href]').first().attr('href')?.match(/#comment\d+_(\d+)$/)?.[1]);
    const postId = idFrom(node.closest('[data-answerid]').attr('data-answerid')) ?? idFrom(node.closest('[data-questionid]').attr('data-questionid')) ?? linkedPostId ?? defaultPostId;
    const parentCommentId = idFrom(node.parents('[itemprop="comment"]').first().attr('data-comment-id') ?? node.parents('[itemprop="comment"]').first().attr('id')?.replace(/^(comment-|follow-up-)/, ''));
    const d = date(own.find('[itemprop="datePublished"]').first().text() || own.find('.comment-date [title],time[title]').first().attr('title'));
    return { id, postId, parentCommentId, url: `https://stackoverflow.com/posts/comments/${id}`, author: author($, own, url), score: number(node.attr('data-comment-score') ?? (own.find('.comment-score').length ? own.find('.comment-score').text() : own.find('[data-so-test^="vote-button-comment-"] .fs-caption').text())), content: extractContent(own.find('.comment-copy,[itemprop="text"]').first().html() ?? '', url).content, createdAt: d.iso, createdAtRaw: d.raw, license: license(own) };
  });
}

function parsePost($: CheerioAPI, root: NodeSet, kind: Post['kind'], questionId: number, url: string): Post {
  const id = idFrom(root.attr(kind === 'question' ? 'data-questionid' : 'data-answerid')) ?? idFrom(root.attr('id')?.replace(/^(question-|answer-)/, ''));
  const body = root.find('.js-post-body,.post-text').first();
  if (!id || !body.length) throw new SourceParseError(`${kind} body`);
  // Ownership and licensing belong to the post's own metadata. Comments and
  // quoted examples can have identical card/metadata classes and are not fallbacks.
  const metadata = root.clone();
  metadata.find('.comments-list,.js-comments-list,.comment,[itemprop="comment"],.js-post-body,.post-text,blockquote,pre,code,script,style').remove();
  const ownerCard = metadata.find('.post-signature.owner').first();
  const creationCard = metadata.find('.s-user-card,.post-signature').filter((_i, el) => /(?:asked|answered)/i.test($(el).find('.s-user-card--time,.user-action-time').text())).last();
  const createdRoot = creationCard.length ? creationCard : ownerCard.length ? ownerCard : metadata.find('[itemprop="author"]').first();
  const editRoot = metadata.find('.s-user-card,.post-signature').filter((_i, el) => /edited/i.test($(el).find('.s-user-card--time,.user-action-time').text())).first();
  const created = date(createdRoot.find('.relativetime[title],time[datetime]').last().attr('title') ?? createdRoot.find('time[datetime]').last().attr('datetime'));
  const edited = date(editRoot.find('.relativetime[title],.relativetime-clean[title],time[datetime]').last().attr('title') ?? editRoot.find('time[datetime]').last().attr('datetime'));
  const c = comments($, root, url, id);
  const scoreRaw = clean(root.find('.js-vote-count,.vote-count-post').first().attr('data-value') || root.attr('data-score') || root.find('.js-vote-count,.vote-count-post').first().text()) || null;
  const result: Post = {
    id, kind, questionId, url: `https://stackoverflow.com/${kind === 'question' ? 'q' : 'a'}/${id}`,
    author: author($, createdRoot, url), score: number(scoreRaw ?? undefined), scoreRaw, scoreApproximate: approximate(scoreRaw ?? undefined),
    accepted: kind === 'answer' && (root.hasClass('accepted-answer') || root.find('.js-accepted-answer-indicator:not(.d-none)').length > 0),
    createdAt: created.iso, createdAtRaw: created.raw, editedAt: edited.iso, editedAtRaw: edited.raw,
    license: license(metadata), ...extractContent(body.html() ?? '', url), comments: c, commentsComplete: false,
  };
  if (kind === 'question') { result.title = clean($('#question-header .question-hyperlink,h1 .question-hyperlink').first().text() || $('h1').first().text()); result.tags = root.find('.post-tag').toArray().map(e => clean($(e).text())); }
  return result;
}

function sidebar($: CheerioAPI, url: string, kind: 'related' | 'linked') {
  const root = kind === 'related' ? $('.sidebar-related,.js-related-questions') : $('.sidebar-linked,.js-linked-questions');
  const items = new Map<number, { id: number; title: string; url: string; score: number | null }>();
  for (const el of root.find('a.question-hyperlink,a[href*="/questions/"],a[href^="/q/"]').toArray()) {
    const node = $(el), href = internal(node.attr('href'), url), id = idFrom(href?.match(/\/(?:questions|q)\/(\d+)/)?.[1]);
    const title = clean(node.text());
    if (!id || !title || node.find('.answer-votes,.votes').length || node.closest('.answer-votes,.votes').length
      || !node.hasClass('question-hyperlink') && /^-?[\d,.]+\s*[kmb]?$/i.test(title)) continue;
    const container = node.closest('.spacer,.s-post-summary');
    const item = { id, title, url: `https://stackoverflow.com/q/${id}`, score: number(container.find('.answer-votes,.votes').first().text()) };
    if (!items.has(id)) items.set(id, item);
  }
  return [...items.values()];
}

export function parseQuestion(html: string, url: string) {
  const $ = document(html, 'question');
  const q = $('.question[data-questionid],#question[data-questionid]').first();
  const questionId = idFrom(q.attr('data-questionid'));
  if (!questionId) throw new SourceParseError('question identifier');
  const question = parsePost($, q, 'question', questionId, url);
  const answers = $('.answer[data-answerid]').toArray().map(el => parsePost($, $(el), 'answer', questionId, url));
  const reportedAnswerCount = number($('#answers-header h2,.answers-subheader').first().text()) ?? number($('[itemprop="answerCount"]').first().attr('content'));
  const claimedCanonical = canonical($, url);
  const canonicalId = idFrom(new URL(claimedCanonical).pathname.match(/^\/(?:questions|q)\/(\d+)(?:\/|$)/)?.[1]);
  const canonicalConflict = canonicalId && canonicalId !== questionId ? claimedCanonical : null;
  return { question, answers, reportedAnswerCount, pagination: pagination($, url), canonicalUrl: canonicalConflict ? question.url : claimedCanonical, canonicalConflict, related: sidebar($, url, 'related'), linked: sidebar($, url, 'linked'),
    sidebarPresence: { related: $('.sidebar-related,.js-related-questions').length > 0, linked: $('.sidebar-linked,.js-linked-questions').length > 0 },
    notice: clean($('.question-status,.js-post-notice').first().text()) || null };
}

export function parseComments(html: string, url: string) {
  const $ = document(html, 'comments');
  const postId = idFrom(new URL(url).pathname.match(/\/posts\/(\d+)\/comments/)?.[1]);
  const items = comments($, $.root(), url, postId);
  // An empty comments endpoint legitimately returns an empty document. A nonempty
  // full page or unexpected fragment must not silently become an empty result.
  if (!items.length && html.trim() && !$('.comments-list,.js-comments-list').length) throw new SourceParseError('comments fragment');
  return { postId, items, sourcePostIds: [...new Set(items.map(item => item.postId).filter((id): id is number => id !== null))], returnedCount: items.length, complete: false, completenessReason: 'Public endpoint window; deleted or otherwise unavailable comments are not included.' };
}

export function parseRelated(html: string, url: string, kind: 'related' | 'linked') {
  const $ = document(html, `${kind} questions`);
  if ($('.s-post-summary').length) return { kind, items: searchItems($, url), pagination: pagination($, url), complete: false };
  if ($('.question[data-questionid]').length) return { kind, items: sidebar($, url, kind), pagination: pagination($, url), complete: false };
  const empty = /no (?:linked|related) questions|0 questions/i.test(clean($('#mainbar').text()));
  if (!empty) throw new SourceParseError(`${kind} questions`);
  return { kind, items: [], pagination: pagination($, url), complete: false };
}

export function parseTags(html: string, url: string) {
  const $ = document(html, 'tags');
  const cells = $('.js-tag-cell,.tag-cell');
  const items = cells.toArray().map(el => {
    const node = $(el), link = node.find('.post-tag').first(), name = clean(link.text());
    if (!name) throw new SourceParseError('tag name');
    const countText = clean(node.find('.fs-caption').text());
    const countMatch = countText.match(/(?:^|\s)([\d,]+)\s+questions?\b/i);
    return { name, url: internal(link.attr('href'), url), excerpt: clean(node.find('.v-truncate4,.excerpt').first().text()), questionCount: number(countMatch?.[1]), activity: countText || null };
  });
  const emptyConfirmed = !items.length && /no tags|0 tags/i.test(clean($('#mainbar,#mainbar-full').text()));
  if (!items.length && !emptyConfirmed) throw new SourceParseError('tag list');
  return { items, pagination: pagination($, url), emptyConfirmed };
}

export function parseTagInfo(html: string, url: string) {
  const $ = document(html, 'tag wiki');
  const body = $('#mainbar .js-post-body,#mainbar .s-prose').first();
  const name = clean($('#mainbar h1').next().find('.post-tag').text() || $('#mainbar .post-tag').first().text()) || decodeURIComponent(new URL(url).pathname.match(/\/tags\/([^/]+)\//)?.[1] ?? '');
  if (!body.length || !name) throw new SourceParseError('tag wiki');
  const excerpt = clean(body.find('#wiki-excerpt').text());
  const relatedTags = $('.related-tags .post-tag,#sidebar .post-tag').toArray().map(e => clean($(e).text()));
  return { name, url: canonical($, url), excerpt, ...extractContent(body.html() ?? '', url), relatedTags: [...new Set(relatedTags)], license: license(body) };
}

export function parseSynonyms(html: string, url: string) {
  const $ = document(html, 'tag synonyms');
  const table = $('#syn-vote-table,#synonyms-table');
  if (!table.length) throw new SourceParseError('tag synonyms table');
  const tag = decodeURIComponent(new URL(url).pathname.match(/\/tags\/([^/]+)\//)?.[1] ?? '');
  const heading = $('h1,h2').filter((_i, el) => /^Tag synonyms for\s/i.test(clean($(el).text()))).first();
  const scope = heading.length ? heading.parent() : table.parent();
  const intro = scope.find('p').filter((_i, el) => !$(el).closest('blockquote,pre,code').length && /^The following tags will be remapped to\s/i.test(clean($(el).text()))).first();
  const approvedTags = intro.next('p').find('a.post-tag');
  if (intro.length && !approvedTags.length) throw new SourceParseError('approved tag synonym mappings');
  const recognizedLayout = !!heading.length && clean(heading.find('.post-tag').first().text()) === tag
    && /Incorrectly tagged questions are hard to find and answer/i.test(clean(heading.parent().text()));
  const approvedRecognized = !!intro.length || recognizedLayout;
  const proposed = table.find('tr').toArray().map(el => {
    const node = $(el), tags = node.find('.post-tag');
    if (!tags.length) {
      if (node.children('td').length && clean(node.text())) throw new SourceParseError('tag synonym proposal rows');
      return null;
    }
    return { from: clean(tags.first().text()), to: tags.length > 1 ? clean(tags.last().text()) : tag, score: number(node.find('.vote-count-post,.js-vote-count,.synonym-score').text()), status: clean(node.find('.synonym-status').text()) || (node.closest('#syn-vote-table').length ? 'proposed' : null) };
  }).filter((x): x is NonNullable<typeof x> => x !== null);
  const approved = approvedTags.toArray().map(el => ({ from: clean($(el).text()), to: tag, score: null as number | null, status: 'approved' as string | null }));
  const unique = new Map<string, (typeof proposed)[number]>();
  for (const item of [...approved, ...proposed]) if (item.from && item.to && !unique.has(`${item.from}\0${item.to}`)) unique.set(`${item.from}\0${item.to}`, item);
  const items = [...unique.values()];
  return { items, pagination: pagination($, url), emptyConfirmed: !items.length && approvedRecognized, complete: false,
    sourceStatus: approvedRecognized ? 'recognized' : 'approved_mappings_unknown',
    sections: { approvedMappingsRecognized: approvedRecognized, proposalTableRecognized: true } };
}

export function parseUser(html: string, url: string) {
  const $ = document(html, 'user profile');
  const root = $('#mainbar-full.user-show-new,.user-show-new');
  const header = root.find('[data-user-id]').filter((_i, e) => $(e).hasClass('fs-headline2') || $(e).hasClass('fs-headline1')).first();
  const id = idFrom(header.attr('data-user-id')) ?? idFrom(new URL(url).pathname.match(/\/users\/(\d+)/)?.[1]);
  const name = clean(header.text() || root.find('.user-card-name').text());
  if (!root.length || !id || !name) throw new SourceParseError('user profile identity');
  const stats: Record<string, number | null> = {};
  const statsRaw: Record<string, string> = {};
  const statsApproximate: Record<string, boolean> = {};
  root.find('.s-card').first().find('.flex--item.md\\:fl-auto').each((_i, el) => {
    const text = clean($(el).text());
    const key = text.match(/(reputation|reached|answers|questions)$/)?.[1];
    if (key) { stats[key] = number(text); statsRaw[key] = text; statsApproximate[key] = key === 'reached' || approximate(text); }
  });
  const about = root.find('.js-about-me-content,#about-me').first();
  const joined = date(root.find('li').filter((_i, e) => /Member for/.test($(e).text())).first().find('[title]').last().attr('title'));
  return { id, name, url: canonical($, url), joinedAt: joined.iso, joinedAtRaw: joined.raw, stats, statsRaw, statsApproximate, ...extractContent(about.html() ?? '', url), topTags: [...new Set(root.find('.post-tag').toArray().map(e => clean($(e).text())))], activityPreview: searchItems($, url), pagination: pagination($, url) };
}

export function parseRevisions(html: string, url: string) {
  const $ = document(html, 'revisions');
  const postId = idFrom(new URL(url).pathname.match(/\/(?:posts|revisions)\/(\d+)/)?.[1]);
  const sourcePostIds = new Set<number>();
  $('.js-revision,.revision').find('a[href],[data-url],[data-full-url],[data-postid],[data-post-id]').addBack('[data-postid],[data-post-id]').each((_i, el) => {
    const node = $(el);
    if (node.closest('.js-post-body,.post-text,.js-revision-comment,.revision-comment,blockquote,pre,code').length) return;
    const explicit = idFrom(node.attr('data-postid') ?? node.attr('data-post-id'));
    if (explicit) sourcePostIds.add(explicit);
    for (const attribute of ['href', 'data-url', 'data-full-url']) {
      const target = internal(node.attr(attribute), url);
      const id = idFrom(target ? new URL(target).pathname.match(/^\/revisions\/(\d+)\//)?.[1] : undefined);
      if (id) sourcePostIds.add(id);
    }
  });
  const revisions = $('.js-revision,.revision').toArray().map(el => {
    const node = $(el);
    const link = node.find('a[href]').filter((_i, e) => !$(e).closest('.js-post-body,.post-text,.js-revision-comment,.revision-comment,blockquote,pre,code').length
      && /\/revisions\/\d+\/\d+(?:$|[?#])/.test($(e).attr('href') ?? '')).first();
    const revisionUrl = internal(link.attr('href'), url);
    const revision = idFrom(revisionUrl?.match(/\/revisions\/\d+\/(\d+)/)?.[1]) ?? number(node.find('[title^="revision "]').first().attr('title'));
    const guid = node.find('[data-guid]').first().attr('data-guid') ?? node.attr('data-guid') ?? null;
    const sourceUrl = internal(node.find('a[href*="/view-source"]').first().attr('href'),url);
    const body = node.find('.js-diff-panel[data-type="InlineHtml"] .js-post-body,.js-post-body').first();
    const d = date(node.find('.relativetime[title]').first().attr('title'));
    const rendered = extractContent(body.html() ?? '', url);
    return { revision, guid, url: revisionUrl, sourceUrl, sourceAvailable:!!sourceUrl, author: author($, node.find('.s-user-card,.user-info').first(), url), createdAt: d.iso, createdAtRaw: d.raw, comment: clean(node.find('.js-revision-comment,.revision-comment').first().text()), bodyKind: body.length ? 'diff' as const : 'not_loaded' as const, bodyComplete: false, ...rendered };
  });
  if (revisions.length) return { postId, sourcePostIds: [...sourcePostIds], revisions, pagination: pagination($, url), snapshot: null, complete: false };
  // /revisions/<post>/<revision> is a formatted historical snapshot, not current.
  const body = $('.js-post-body,.post-text').first();
  const exact = new URL(url).pathname.match(/^\/revisions\/(\d+)\/(\d+)\/?$/);
  if (body.length && exact) return { postId, sourcePostIds: [...sourcePostIds], revisions: [], pagination: pagination($, url), snapshot: { revision: Number(exact[2]), url: canonical($, url), bodyKind: 'historical_snapshot' as const, ...extractContent(body.html() ?? '', url) }, complete: false };
  throw new SourceParseError('revision list or historical snapshot');
}

export function parseFeed(xml: string, url: string) {
  let $ = load(xml, { xmlMode: true });
  if (!$('feed').length) {
    // Chromium renders XML in a single escaped <pre>; unwrap only this shape.
    const outer = load(xml);
    const text = outer('body > pre:only-child').text();
    if (!/^\s*(?:<\?xml[^>]*>\s*)?<feed\b/.test(text)) throw new SourceParseError('Atom feed');
    $ = load(text, { xmlMode: true });
  }
  const root = $('feed').first();
  const feedIdentity = (value: string) => {
    try {
      const target = new URL(value);
      return target.origin === 'https://stackoverflow.com' && !target.username && !target.password && !target.hash
        && /^\/feeds(?:\/question\/\d+|\/tag(?:\/[^/]+)?)?\/?$/.test(target.pathname) ? target.href : null;
    } catch { return null; }
  };
  const feedId = feedIdentity(clean(root.children('id').text()));
  const self = root.children('link[rel="self"]').attr('href');
  const feedSelfUrl = self ? feedIdentity(self) : null;
  if (!root.length || !feedId || self && !feedSelfUrl) throw new SourceParseError('Stack Overflow Atom feed identity');
  const feedLicenseUrl = referenceUrl(root.children('creativeCommons\\:license').text().trim(), url);
  const items = root.children('entry').toArray().map(el => {
    const node = $(el), idUrl = clean(node.children('id').text()), alternate = node.children('link[rel="alternate"]').attr('href');
    const href = internal(alternate ?? idUrl, url);
    const citation = (value: string) => {
      const target = referenceUrl(value, url);
      if (!target || new URL(target).origin !== 'https://stackoverflow.com') return null;
      const parsed = new URL(target);
      const match = parsed.pathname.match(/^\/(?:questions|q)\/(\d+)(?:\/[^/]+)?(?:\/(\d+))?\/?$/);
      if (!match) return null;
      const questionId = idFrom(match[1]);
      const pathAnswer = idFrom(match[2]);
      const fragmentAnswer = idFrom(parsed.hash.match(/^#(\d+)$/)?.[1]);
      if (pathAnswer && fragmentAnswer && pathAnswer !== fragmentAnswer) return null;
      return { questionId, answerId: pathAnswer ?? fragmentAnswer };
    };
    const idCitation = citation(idUrl), alternateCitation = alternate ? citation(alternate) : null;
    if (!idCitation || alternate && !alternateCitation
      || alternateCitation && (idCitation.questionId !== alternateCitation.questionId
        || idCitation.answerId && alternateCitation.answerId && idCitation.answerId !== alternateCitation.answerId)) throw new SourceParseError('consistent feed entry identity');
    const questionId = idCitation.questionId;
    const answerId = idCitation.answerId ?? alternateCitation?.answerId ?? null;
    const id = answerId ?? questionId;
    if (!href || !id || !questionId) throw new SourceParseError('feed entry citation');
    const created = date(node.children('published').text()), updated = date(node.children('updated').text());
    const authorUrl = internal(node.children('author').children('uri').text(), url);
    const summary = node.children('summary');
    const summaryType = summary.attr('type') ?? 'text';
    const content = summaryType === 'text' ? { content: summary.text(), codeBlocks: [], references: [] }
      : extractContent(summaryType === 'html' ? summary.text() : summary.html() ?? '', url);
    return { id, kind: answerId ? 'answer' as const : 'question' as const, questionId, answerId, url: `https://stackoverflow.com/${answerId ? 'a' : 'q'}/${id}`, title: clean(node.children('title').text()), score: number(node.children('re\\:rank').text()), author: { id: idFrom(authorUrl?.match(/\/users\/(\d+)/)?.[1]), name: clean(node.children('author').children('name').text()), url: authorUrl }, tags: node.children('category').toArray().map(c => $(c).attr('term') ?? ''), createdAt: created.iso, createdAtRaw: created.raw, updatedAt: updated.iso, updatedAtRaw: updated.raw, license: { name: feedLicenseUrl ? 'CC BY-SA (feed declaration)' : null, url: feedLicenseUrl, source: feedLicenseUrl ? 'feed' as const : 'unknown' as const }, bodyKind: 'feed_summary' as const, bodyComplete: false, ...content };
  });
  return { title: clean(root.children('title').text()), subtitle: clean(root.children('subtitle').text()), url, feedId, feedSelfUrl, updatedAt: date(root.children('updated').text()).iso, items, complete: false, completenessReason: 'Bounded upstream Atom window. Entry summaries and omitted posts are not a complete discussion.' };
}

export function parseTimeline(html: string, url: string) {
  const $ = document(html, 'post timeline');
  const table = $('table.post-timeline');
  if (!table.length) throw new SourceParseError('post timeline');
  const postId = idFrom(new URL(url).pathname.match(/\/posts\/(\d+)\/timeline/)?.[1]);
  const sourcePostIds = new Set<number>();
  table.find('[data-postid],[data-post-id]').addBack().each((_i, el) => {
    const node = $(el);
    if (node.closest('.event-comment,blockquote,pre,code').length) return;
    const id = idFrom(node.attr('data-postid') ?? node.attr('data-post-id'));
    if (id) sourcePostIds.add(id);
  });
  let headerPostId: number | null = null;
  $('#question-header a[href],h1 a[href]').each((_i, el) => {
    if (headerPostId) return;
    const href = referenceUrl($(el).attr('href'), url);
    if (!href) return;
    const target = new URL(href);
    if (target.origin !== 'https://stackoverflow.com') return;
    const id = idFrom(target.pathname.match(/^\/a\/(\d+)(?:\/|$)/)?.[1])
      ?? idFrom(target.pathname.match(/^\/questions\/\d+\/[^/]+\/(\d+)(?:\/|$)/)?.[1])
      ?? idFrom(target.hash.match(/^#(\d+)$/)?.[1])
      ?? idFrom(target.pathname.match(/^\/(?:questions|posts|q)\/(\d+)(?:\/|$)/)?.[1]);
    if (id) headerPostId = id;
  });
  if (headerPostId) sourcePostIds.add(headerPostId);
  const items = table.find('tbody tr[data-eventtype]').toArray().map(el => {
    const node = $(el), cells = node.children('td');
    const d = date(node.find('.creation-date [title]').first().attr('title'));
    const action = cells.eq(2);
    const link = action.find('a[href]').first();
    const licenseText = clean(cells.length >= 6 ? cells.eq(4).text() : '');
    const version = licenseText.match(/CC BY-SA\s+(\d\.\d)/i)?.[1];
    return {
      eventId: node.attr('data-eventid') ?? null, eventType: node.attr('data-eventtype') ?? null,
      createdAt: d.iso, createdAtRaw: d.raw, action: clean(action.text()),
      url: internal(link.attr('href'), url), author: author($, cells.eq(3), url),
      deleted: node.hasClass('deleted-event'), comment: extractContent(node.find('.event-comment').html() ?? '', url).content,
      license: { name: licenseText || null, url: version ? `https://creativecommons.org/licenses/by-sa/${version}/` : null, source: licenseText ? 'post' as const : 'unknown' as const },
    };
  });
  return { postId, sourcePostIds: [...sourcePostIds], items, pagination: pagination($, url), complete: false, completenessReason: 'Visible public timeline rows only; private/deleted event details and other pages may be unavailable.' };
}

export function parseRevision(html: string, url: string) {
  const $ = document(html, 'revision source');
  const path = new URL(url).pathname;
  const revisionId = path.match(/^\/revisions\/([0-9a-f-]{36})\/view-source\/?$/i)?.[1];
  const source = $('body > pre');
  if (!revisionId || source.length !== 1 || $('body').children().not('pre,script').length
    || !new RegExp(`Revision ${revisionId}`, 'i').test($('title').text())) throw new SourceParseError('revision source');
  return { revisionId, url, bodyKind: 'historical_source' as const, format: 'markdown' as const, content: source.text(), bodyComplete: true, author: null, license: { name: null, url: null, source: 'unknown' as const }, attributionNote: 'Fetch the post revision list to associate this UUID with its author, publication date, post and license.' };
}
