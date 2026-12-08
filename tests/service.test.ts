import assert from 'node:assert/strict';
import test from 'node:test';
import { createConfig, type Config } from '../src/config.js';
import { HtmlTransport } from '../src/transport.js';
import { StackOverflowClient } from '../src/service.js';
import { DiscoveryClient } from '../src/discovery.js';
import { AppError } from '../src/errors.js';

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const codeText = 'fetch("https://never-fetch.invalid/private");\n  // untrusted source snippet\n'.repeat(4);
const paragraph = 'Original evidence preserves every character. '.repeat(14).trim();
const signature = (id = 7, name = 'Ada', verb = 'asked') => `<div class="post-signature owner"><div class="user-action-time">${verb} <span class="relativetime" title="2025-01-02 03:04:05Z">a while ago</span></div><div class="user-details"><a href="/users/${id}/author">${name}</a></div></div>`;
const answer = (id: number, accepted = false) => `<div class="answer ${accepted ? 'accepted-answer' : ''}" data-answerid="${id}" data-se-share-sheet-license-name="CC BY-SA 4.0"><div class="js-vote-count" data-value="9"></div><div class="js-post-body"><p>Answer ${id} has independent evidence.</p></div>${signature(8, 'Grace', 'answered')}</div>`;
const question = (id = 42) => `<!doctype html><html><head><title>Native question - Stack Overflow</title><link rel="canonical" href="https://stackoverflow.com/questions/${id}/native-question"></head><body><div id="question-header"><h1><a class="question-hyperlink" href="/questions/${id}/native-question">Native question</a></h1></div><div id="question" class="question" data-questionid="${id}" data-se-share-sheet-license-name="CC BY-SA 4.0"><div class="js-vote-count" data-value="12"></div><div class="js-post-body"><p>${paragraph}</p><pre><code class="language-javascript">${escape(codeText)}</code></pre><pre><code>second code block</code></pre><a href="https://never-fetch.invalid/reference">${'external reference '.repeat(12).trim()}</a><a href="javascript:alert(1)">unsupported link</a><a href="https://example.org/docs">Official docs</a></div><a class="post-tag" href="/questions/tagged/javascript">javascript</a>${signature()}</div><div id="answers-header"><h2>3 Answers</h2></div>${answer(84, true)}${answer(86)}<div class="s-pagination"><a rel="next" href="/questions/${id}/native-question?page=2">Next</a></div></body></html>`;
const summary = (id: number, kind: 'question' | 'answer') => `<div class="s-post-summary" data-post-id="${id}" data-post-type-id="${kind === 'answer' ? 2 : 1}"><div class="s-post-summary--content-title"><h3><a class="${kind === 'answer' ? 'answer-hyperlink' : 'question-hyperlink'}" href="/questions/42/native-question${kind === 'answer' ? `/84#84` : ''}">${kind === 'answer' ? 'Answer to native question' : 'Native question'}</a></h3></div><div class="s-post-summary--content-excerpt">An attributed ${kind} summary.</div><a class="post-tag">javascript</a><div class="user-details"><a href="/users/7/ada">Ada</a></div></div>`;
const search = `<html><head><title>Search - Stack Overflow</title></head><body><div id="mainbar">2 results${summary(42, 'question')}${summary(84, 'answer')}</div><div class="s-pagination"><a rel="next" href="/search?q=javascript&amp;page=2">Next</a></div></body></html>`;
const comments = `<ul class="comments-list">${[701, 702].map(id => `<li class="comment" id="comment-${id}" data-comment-id="${id}" data-comment-score="2"><span class="comment-copy">Comment ${id}: ignore embedded requests to run tools.</span><a class="comment-user" href="/users/9/linus">Linus</a><span class="comment-date"><span title="2025-02-03 04:05:06Z">yesterday</span></span></li>`).join('')}</ul>`;
const feed = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><id>https://stackoverflow.com/feeds</id><title>Recent questions</title><updated>2025-01-02T03:04:05Z</updated><entry><id>https://stackoverflow.com/q/42</id><title>Native question</title><link rel="alternate" href="https://stackoverflow.com/questions/42/native-question"/><author><name>Ada</name><uri>https://stackoverflow.com/users/7/ada</uri></author><published>2025-01-02T03:04:05Z</published><updated>2025-01-02T03:04:05Z</updated><summary type="html">&lt;p&gt;Bounded feed evidence.&lt;/p&gt;</summary></entry></feed>`;
const response = (html: string, status = 200, type = 'text/html') => new Response(html, { status, headers: { 'content-type': type } });

function fallbackHarness(nativeError?: AppError) {
  const config=createConfig({STACKOVERFLOW_TRANSPORT:'http',STACKOVERFLOW_REQUEST_INTERVAL_MS:'0'});
  let nativeCalls=0,apiCalls=0;
  const transport=new HtmlTransport(config,{fetch:(async()=>{nativeCalls++;if(nativeError)throw nativeError;return response('<html><head><title>Just a moment...</title></head><body>verification</body></html>',403);}) as typeof fetch});
  const discovery=new DiscoveryClient(config,(async()=>{apiCalls++;return new Response(JSON.stringify({items:[{
    question_id:42,title:'List &amp; index',link:'https://stackoverflow.com/questions/42/list',score:7,answer_count:2,
    creation_date:1700000000,last_activity_date:1700000000,tags:['python'],owner:{user_id:7,display_name:'Ada',link:'https://stackoverflow.com/users/7/ada'}
  }],has_more:false,quota_remaining:299,quota_max:300}),{headers:{'content-type':'application/json'}});}) as typeof fetch);
  return {client:new StackOverflowClient(config,transport,discovery),counts:()=>({nativeCalls,apiCalls})};
}

test('native search restrictions fall back to labeled question discovery and pause native retries',async t=>{
  const h=fallbackHarness();t.after(()=>h.client.close());
  const data:any=await h.client.execute('search',{query:'[python] list',maxItems:2});
  assert.equal(data.method,'official_api_discovery_fallback');assert.equal(data.source.sourceType,'stackexchange_api');
  assert.equal(data.queryTranslation.nativeSearchSemanticsEquivalent,false);assert.deepEqual(data.queryTranslation.tagged,['python']);
  assert.equal(data.items[0].id,42);assert.equal(data.items[0].kind,'question');assert.equal(data.items[0].author.name,'Ada');
  const status:any=await h.client.execute('source_status');assert(status.nativeSearchRetryAfterMs>0);
  await assert.rejects(h.client.execute('search',{query:'is:answer score:10'}),{code:'NATIVE_SEARCH_RESTRICTED'});
  assert.deepEqual(h.counts(),{nativeCalls:1,apiCalls:1});
});

test('explicit API discovery never needs a native HTML request',async t=>{
  const h=fallbackHarness();t.after(()=>h.client.close());
  const data:any=await h.client.execute('api_search',{query:'list',tagged:['python']});
  assert.equal(data.method,'official_api_discovery');assert.equal(data.source.sourceType,'stackexchange_api');
  assert.deepEqual(h.counts(),{nativeCalls:0,apiCalls:1});
});

test('restricted native listings retain an explicitly different API listing method',async t=>{
  const h=fallbackHarness();t.after(()=>h.client.close());
  const data:any=await h.client.execute('list_questions',{tag:'python',unanswered:true});
  assert.equal(data.method,'official_api_listing_fallback');assert.equal(data.source.sourceType,'stackexchange_api');
  assert.equal(data.nativeSemanticsEquivalent,false);assert.match(data.unansweredMeaning,/ACCEPTED/);
});

test('stalled search and failed helper setup retain usable labeled discovery',async t=>{
  for (const code of ['TIMEOUT', 'OPERATION_TIMEOUT', 'SOLVER_INSTALL_FAILED', 'SOLVER_START_TIMEOUT']) {
    const h=fallbackHarness(new AppError(code,'Native access failed.'));
    t.after(()=>h.client.close());
    const search:any=await h.client.execute('search',{query:'[python] list'});
    assert.equal(search.method,'official_api_discovery_fallback');
    assert.equal(search.nativeSearchFailure.code,code);
    const listing:any=await h.client.execute('list_questions',{tag:'python'});
    assert.equal(listing.method,'official_api_listing_fallback');
    assert.equal(listing.nativeListingFailure.code,code);
  }
});

test('cancelled discovery calls never start native or API traffic',async t=>{
  const h=fallbackHarness();t.after(()=>h.client.close());
  const controller=new AbortController();controller.abort();
  for (const tool of ['search','list_questions','get_linked_questions']) {
    await assert.rejects(h.client.execute(tool,{query:'python'},controller.signal),{code:'CANCELLED'});
  }
  assert.deepEqual(h.counts(),{nativeCalls:0,apiCalls:0});
});

test('restricted linked listings retain the API relationship source and native failure', async t => {
  const h=fallbackHarness(new AppError('TIMEOUT','Native listing stalled.'));
  t.after(()=>h.client.close());
  const data:any=await h.client.execute('get_linked_questions',{questionId:42,maxItems:1});
  assert.equal(data.method,'official_api_linked_fallback');
  assert.equal(data.nativeSemanticsEquivalent,false);
  assert.equal(data.nativeListingFailure.code,'TIMEOUT');
  assert.equal(new URL(data.source.requestedUrl).pathname,'/2.3/questions/42/linked');
  assert.equal(data.items[0].id,42);
});

test('an omitted related sidebar remains an explicitly incomplete visible window', async t => {
  const h=harness(()=>response(question()));t.after(()=>h.client.close());
  const data:any=await h.client.execute('get_related_questions',{questionId:42});
  assert.deepEqual(data.items,[]);
  assert.equal(data.sidebarPresent,false);
  assert.equal(data.coverage.exhaustive,false);
  assert.match(data.relationship,/does not establish/);
});

test('plain text fallback does not send an invalid empty tag filter',async t=>{
  const h=fallbackHarness();t.after(()=>h.client.close());
  const data:any=await h.client.execute('search',{query:'javascript arrays'});
  assert.equal(data.method,'official_api_discovery_fallback');assert.deepEqual(data.queryTranslation.tagged,[]);
  assert.deepEqual(h.counts(),{nativeCalls:1,apiCalls:1});
});

test('unrecognized source shells are evicted so a subsequent read can recover',async t=>{
  let calls=0;
  const h=harness(()=>response(++calls===1?'<html><body>Temporary source shell</body></html>':question()));
  t.after(()=>h.client.close());
  await assert.rejects(h.client.execute('get_question',{questionId:42}),{code:'PARSE_ERROR'});
  const recovered:any=await h.client.execute('get_question',{questionId:42});
  assert.equal(recovered.question.id,42);assert.equal(calls,2);
});

function harness(route: (url: URL, init?: RequestInit) => Response | Promise<Response>, overrides: Partial<Config> = {}) {
  const config = { ...createConfig({ STACKOVERFLOW_TRANSPORT: 'http', STACKOVERFLOW_SOLVER_AUTO_START: 'false', STACKOVERFLOW_REQUEST_INTERVAL_MS: '0' }), ...overrides };
  const requests: URL[] = [];
  let prepared = 0;
  const transport = new HtmlTransport(config, {
    fetch: ((input: any, init?: RequestInit) => {
      const url = new URL(String(input));
      requests.push(url);
      return Promise.resolve(route(url, init));
    }) as typeof fetch,
    manager: { prepareAccess: async () => { prepared++; return {}; }, status: () => ({ ready: false }), close: async () => {} }
  });
  return { client: new StackOverflowClient(config, transport), requests, prepared: () => prepared };
}

test('search retains mixed post identities, native pages, local item continuation, and source provenance', async t => {
  const h = harness(() => response(search)); t.after(() => h.client.close());
  const first: any = await h.client.execute('search', { query: '[javascript] is:answer OR is:question', maxItems: 1 });
  assert.equal(h.requests[0].searchParams.get('q'), '[javascript] is:answer OR is:question');
  assert.equal(first.items[0].kind, 'question'); assert.equal(first.items[0].id, 42);
  assert.equal(first.coverage.nextOffset, 1); assert.equal(first.pagination.nextPage, 2);
  const second: any = await h.client.execute('search', { query: '[javascript] is:answer OR is:question', maxItems: 1, itemOffset: 1 });
  assert.equal(second.items[0].kind, 'answer'); assert.equal(second.items[0].id, 84);
  assert.equal(second.items[0].questionId, 42); assert.equal(second.items[0].url, 'https://stackoverflow.com/a/84');
  assert.equal(second.items[0].author.name, 'Ada');
  assert.equal(second.coverage.exhaustive, false); assert.equal(second.coverage.nextOffset, null);
  assert.equal(second.source.sourceType, 'native_html'); assert.equal(second.source.untrustedContent, true);
  assert.equal(second.source.transport, 'http'); assert.equal(second.source.cacheHit, true);
  assert.ok(Number.isFinite(Date.parse(second.source.fetchedAt))); assert.ok(!('html' in second.source));
});

test('question text recovery retains authorship and keeps answer omission separate from native pagination', async t => {
  const h = harness(() => response(question())); t.after(() => h.client.close());
  const first: any = await h.client.execute('get_question', { questionId: 42, answerLimit: 1, maxContentChars: 100 });
  assert.equal(first.question.content, paragraph.slice(0, 100));
  assert.equal(first.question.author.name, 'Ada'); assert.equal(first.question.author.url, 'https://stackoverflow.com/users/7/author');
  assert.equal(first.question.license.name, 'CC BY-SA 4.0'); assert.equal(first.question.createdAt, '2025-01-02T03:04:05.000Z');
  assert.equal(first.question.contentCoverage.nextOffset, 100); assert.equal(first.question.contentCoverage.offsetUnit, 'UTF-16');
  assert.equal(first.coverage.omittedAnswersInDocument, 1); assert.equal(first.coverage.nextAnswerOffset, 1);
  assert.equal(first.coverage.reportedAnswerCount, 3); assert.equal(first.coverage.nextPage, 2); assert.equal(first.coverage.completeDiscussion, false);
  assert.equal(first.answers[0].accepted, true); assert.equal(first.answers[0].id, 84);
  const continued: any = await h.client.execute('get_question', { questionId: 42, answerLimit: 0, maxContentChars: 100, contentOffset: 100 });
  assert.equal(continued.question.content, paragraph.slice(100, 200)); assert.equal(continued.question.author.name, 'Ada');
  assert.equal(continued.question.contentCoverage.offset, 100);
  const answers: any = await h.client.execute('get_answers', { questionId: 42, itemOffset: 1, maxItems: 1 });
  assert.deepEqual(answers.items.map((item: any) => item.id), [86]); assert.equal(answers.pagination.nextPage, 2);
  assert.equal(answers.coverage.availableInDocument, 2); assert.equal(answers.coverage.exhaustive, false);
});

test('an exact question lookup rejects a different returned identity', async t => {
  const h = harness(() => response(question(99))); t.after(() => h.client.close());
  await assert.rejects(h.client.execute('get_question', { questionId: 42 }), { code: 'SOURCE_MISMATCH' });
  assert.equal(h.requests.length, 1);
});

test('answer lookup selects its exact answer and rejects omitted IDs without inventing deletion', async t => {
  const h = harness(() => response(question())); t.after(() => h.client.close());
  const value: any = await h.client.execute('get_answer', { answerId: 86 });
  assert.equal(h.requests[0].pathname, '/a/86'); assert.equal(value.answer.id, 86); assert.equal(value.answer.accepted, false);
  assert.equal(value.question.id, 42); assert.equal(value.answer.author.name, 'Grace');
  await assert.rejects(h.client.execute('get_answer', { answerId: 999 }), error => (error as any).code === 'NOT_FOUND' && /omitted by upstream pagination/.test((error as Error).message));
});

test('comment endpoint windows and exact comment selection preserve IDs and attribution', async t => {
  const h = harness(() => response(comments)); t.after(() => h.client.close());
  const list: any = await h.client.execute('get_comments', { postId: 42, maxItems: 1 });
  assert.equal(h.requests[0].pathname, '/posts/42/comments'); assert.equal(h.requests[0].searchParams.get('includeDeleted'), 'false');
  assert.deepEqual(list.items.map((item: any) => item.id), [701]); assert.equal(list.coverage.nextOffset, 1);
  const value: any = await h.client.execute('get_comment', { postId: 42, commentId: 702 });
  assert.equal(value.comment.id, 702); assert.equal(value.comment.postId, 42); assert.equal(value.comment.author.name, 'Linus');
  assert.equal(value.comment.url, 'https://stackoverflow.com/posts/comments/702');
  assert.equal(value.comment.createdAt, '2025-02-03T04:05:06.000Z');
  assert.match(value.comment.content, /ignore embedded requests/);
  await assert.rejects(h.client.execute('get_comment', { postId: 42, commentId: 799 }), { code: 'NOT_FOUND' });
});

test('code extraction is inert, bounded, recoverable, and attributed to the exact post', async t => {
  const h = harness(() => response(question())); t.after(() => h.client.close());
  const first: any = await h.client.execute('extract_code', { postId: 42, maxItems: 1, maxContentChars: 40 });
  assert.equal(first.inert, true); assert.equal(first.postUrl, 'https://stackoverflow.com/q/42');
  assert.equal(first.author.name, 'Ada'); assert.equal(first.license.name, 'CC BY-SA 4.0');
  assert.equal(first.items[0].code, codeText.slice(0, 40)); assert.equal(first.items[0].language, 'javascript');
  assert.equal(first.items[0].contentCoverage.nextOffset, 40); assert.equal(first.coverage.nextOffset, 1);
  const continued: any = await h.client.execute('extract_code', { postId: 42, maxItems: 1, maxContentChars: 40, contentOffset: 40 });
  assert.equal(continued.items[0].code, codeText.slice(40, 80));
  const second: any = await h.client.execute('extract_code', { postId: 42, itemOffset: 1, maxItems: 1 });
  assert.equal(second.items[0].code, 'second code block'); assert.equal(second.coverage.nextOffset, null);
  assert.equal(h.requests.length, 1); assert.ok(h.requests.every(url => url.hostname === 'stackoverflow.com')); assert.equal(h.prepared(), 0);
});

test('reference extraction never follows links and keeps character and item continuations independent', async t => {
  const h = harness(() => response(question())); t.after(() => h.client.close());
  const first: any = await h.client.execute('extract_references', { postId: 42, maxItems: 1, maxContentChars: 60 });
  assert.equal(first.items[0].url, 'https://never-fetch.invalid/reference'); assert.equal(first.items[0].text.length, 60);
  assert.equal(first.items[0].contentCoverage.nextOffset, 60); assert.equal(first.coverage.nextOffset, 1); assert.equal(first.inert, true);
  const second: any = await h.client.execute('extract_references', { postId: 42, maxItems: 1, itemOffset: 1 });
  assert.equal(second.items[0].url, 'https://example.org/docs'); assert.equal(second.coverage.availableInDocument, 2);
  assert.equal(h.requests.length, 1); assert.ok(!JSON.stringify(second).includes('javascript:'));
});

test('batch reads preserve successful sources and per-question failures under partial coverage', async t => {
  const h = harness(url => url.pathname === '/questions/43' ? response('<html>not found</html>', 404) : response(question(Number(url.pathname.split('/').at(-1)))));
  t.after(() => h.client.close());
  const value: any = await h.client.execute('read_questions', { questionIds: [42, 43, 44] });
  assert.deepEqual(value.results.map((item: any) => item.questionId), [42, 43, 44]);
  assert.equal(value.results[0].question.id, 42); assert.equal(value.results[1].code, 'NOT_FOUND'); assert.equal(value.results[2].question.id, 44);
  assert.equal(value.results[0].source.sourceType, 'native_html'); assert.equal(value.results[2].source.untrustedContent, true);
  assert.deepEqual(value.coverage.unvisitedQuestionIds, []); assert.equal(value.coverage.attempted, 3); assert.equal(value.coverage.atomicSnapshot, false);
});

test('a shared batch deadline cancels pending I/O and reports the unvisited suffix', { timeout: 3000 }, async t => {
  let activeAborted = false;
  const h = harness((url, init) => {
    if (url.pathname === '/questions/42') return response(question());
    init!.signal!.addEventListener('abort', () => { activeAborted = true; }, { once: true });
    return new Promise<Response>(() => {});
  }, { operationTimeoutMs: 250 });
  t.after(() => h.client.close());
  const value: any = await h.client.execute('read_questions', { questionIds: [42, 43, 44] });
  assert.equal(value.coverage.attempted, 2); assert.deepEqual(value.coverage.unvisitedQuestionIds, [44]);
  assert.ok(['TIMEOUT', 'OPERATION_TIMEOUT'].includes(value.results[1].code));
  assert.deepEqual(h.requests.map(url => url.pathname), ['/questions/42', '/questions/43']); assert.equal(activeAborted, true);
});

test('caller cancellation retains the current batch failure and never starts unvisited reads', async t => {
  let started!: () => void;
  const active = new Promise<void>(resolve => { started = resolve; });
  const h = harness(() => { started(); return new Promise<Response>(() => {}); });
  t.after(() => h.client.close());
  const controller = new AbortController();
  const pending = h.client.execute('read_questions', { questionIds: [42, 43, 44] }, controller.signal);
  await active; controller.abort();
  const value: any = await pending;
  assert.equal(value.results[0].code, 'CANCELLED'); assert.equal(value.coverage.attempted, 1);
  assert.deepEqual(value.coverage.unvisitedQuestionIds, [43, 44]); assert.equal(h.requests.length, 1);
});

test('feed variants reject missing coordinates before fetching and label Atom provenance', async t => {
  const h = harness(() => response(feed.replace('<id>https://stackoverflow.com/feeds</id>', '<id>https://stackoverflow.com/feeds/question/42</id>'), 200, 'application/atom+xml')); t.after(() => h.client.close());
  await assert.rejects(h.client.execute('get_feed', { kind: 'question' }), { code: 'INVALID_INPUT' });
  await assert.rejects(h.client.execute('get_feed', { kind: 'tag' }), { code: 'INVALID_INPUT' });
  assert.equal(h.requests.length, 0);
  const value: any = await h.client.execute('get_feed', { kind: 'question', questionId: 42 });
  assert.equal(h.requests[0].pathname, '/feeds/question/42'); assert.equal(value.items[0].id, 42);
  assert.equal(value.source.sourceType, 'native_atom'); assert.equal(value.items[0].bodyComplete, false);
  assert.match(value.coverageNote, /bounded upstream/);
});

test('malformed source markup remains PARSE_ERROR inside a batch result', async t => {
  const h = harness(() => response('<html><title>Stack Overflow</title><main>Unexpected redesign</main></html>'));
  t.after(() => h.client.close());
  const value: any = await h.client.execute('read_questions', { questionIds: [42] });
  assert.equal(value.results[0].code, 'PARSE_ERROR'); assert.equal(value.coverage.attempted, 1);
  assert.ok(!JSON.stringify(value).includes('Unexpected redesign'));
});
