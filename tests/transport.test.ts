import test from 'node:test';
import assert from 'node:assert/strict';
import { HtmlTransport } from '../src/transport.js';
import { createConfig } from '../src/config.js';
import { errorPayload } from '../src/errors.js';

const config = () => createConfig({ STACKOVERFLOW_SOLVER_AUTO_START: 'false', STACKOVERFLOW_REQUEST_INTERVAL_MS: '0' });
const doc = (body = '<html><title>Stack Overflow</title><div id="question">readable</div></html>', status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
const challenge = '<html><title>Just a moment...</title><div id="challenge-running"></div></html>';
const manager = () => ({ prepareAccess: async () => ({ ready: true }), status: () => ({ ready: true }), close: async () => {} });
const fakeFetch = (callback: (url: string, init?: RequestInit) => Promise<Response> | Response) => ((input: any, init?: RequestInit) => Promise.resolve(callback(String(input), init))) as typeof fetch;

test('a successful blank comment fragment remains a valid empty public window',async()=>{
  const transport=new HtmlTransport(config(),{manager:manager(),fetch:fakeFetch(()=>doc(''))});
  const result=await transport.get('https://stackoverflow.com/posts/42/comments');
  assert.equal(result.html,'');assert.equal(result.httpStatus,200);
  await assert.rejects(transport.get('https://stackoverflow.com/search?q=empty'),{code:'EMPTY_RESPONSE'});
  await transport.close();
});

test('Retry-After beyond five minutes never resumes earlier than requested',async()=>{
  const transport=new HtmlTransport(config(),{manager:manager(),fetch:fakeFetch(()=>doc('rate limit',429,{'retry-after':'3600'}))});
  await assert.rejects(transport.get('https://stackoverflow.com/questions/42'),error=>{
    assert.equal((error as any).code,'RATE_LIMITED');assert((error as any).details.retryAfterMs>=3_599_000);return true;
  });
  assert(transport.status().cooldownRemainingMs>3_590_000);
  await transport.close();
});

test('a per-read native budget bounds a helper that never answers',async()=>{
  let aborted=false;
  const transport=new HtmlTransport({...config(),transport:'solver'},{manager:manager(),fetch:fakeFetch((_url,init)=>{
    init?.signal?.addEventListener('abort',()=>{aborted=true;},{once:true});
    return new Promise(()=>{});
  })});
  const started=Date.now();
  await assert.rejects(transport.get('https://stackoverflow.com/questions/42',{timeoutMs:30}),{code:'OPERATION_TIMEOUT'});
  assert(Date.now()-started<1000);assert.equal(aborted,true);
  await transport.close();
});

test('HTTP source attribution survives caching and fresh forces a new read', async () => {
  let calls = 0;
  const transport = new HtmlTransport(config(), { manager: manager(), fetch: fakeFetch(() => { calls++; return doc(); }) });
  const first = await transport.get('https://stackoverflow.com/questions/42');
  const second = await transport.get('https://stackoverflow.com/questions/42');
  assert.equal(calls, 1); assert.equal(first.cacheHit, false); assert.equal(second.cacheHit, true);
  assert.equal(second.fetchedAt, first.fetchedAt); assert.equal(second.httpStatusSource, 'observed');
  await transport.get('https://stackoverflow.com/questions/42', { fresh: true });
  assert.equal(calls, 2); assert.equal(transport.clearCache(), 1);
  await transport.close();
});

test('auto fallback obtains rendered HTML and never invents observed helper HTTP status', async () => {
  const calls: string[] = [];
  const transport = new HtmlTransport(config(), { manager: manager(), fetch: fakeFetch((url, init) => {
    calls.push(url);
    if (url.includes('127.0.0.1')) {
      const request = JSON.parse(init!.body as string);
      assert.equal(request.cmd, 'request.get'); assert.equal(request.url, 'https://stackoverflow.com/questions/42');
      assert.ok(request.maxTimeout > 0 && request.maxTimeout <= 120_000);
      return Response.json({ status: 'ok', solution: { response: '<html><div id="question">real</div></html>', url: request.url + '/a-title', status: 200, cookies: [{ secret: 'never-return' }] } });
    }
    return doc(challenge, 403);
  }) });
  const result = await transport.get('https://stackoverflow.com/questions/42');
  assert.equal(result.transport, 'solver_html'); assert.equal(result.httpStatus, null); assert.equal(result.httpStatusSource, 'unknown');
  assert.equal(calls.length, 2); assert.ok(!JSON.stringify(result).includes('never-return'));
  await transport.close();
});

test('explicit HTTP mode reports challenges without invoking the helper', async () => {
  let prepared = false;
  const m = manager(); m.prepareAccess = async () => { prepared = true; return {}; };
  const transport = new HtmlTransport({ ...config(), transport: 'http' }, { manager: m, fetch: fakeFetch(() => doc(challenge, 403)) });
  await assert.rejects(transport.get('https://stackoverflow.com/questions/42'), { code: 'CHALLENGE_REQUIRED' });
  assert.equal(prepared, false); assert.equal(transport.status().cacheEntries, 0);
  await transport.close();
});

test('automatic mode retains a recovered browser transport without fresh anonymous probes', async t => {
  let native = 0, rendered = 0;
  const transport = new HtmlTransport(config(), { manager: manager(), fetch: fakeFetch((url, init) => {
    if (!url.includes('127.0.0.1')) { native++; return doc(challenge, 403); }
    rendered++;
    const request = JSON.parse(init!.body as string);
    return Response.json({ status: 'ok', solution: { response: '<html><div id="question">original</div></html>', url: request.url, status: 200 } });
  }) });
  t.after(() => transport.close());
  await transport.get('https://stackoverflow.com/questions/42');
  transport.clearCache();
  await transport.get('https://stackoverflow.com/posts/42/comments', { fresh: true });
  assert.equal(native, 1); assert.equal(rendered, 2);
  assert.equal(transport.status().autoUsingSolver, true);
});

test('an unresolved solver challenge is not cached as source data', async () => {
  let calls = 0;
  const transport = new HtmlTransport({ ...config(), transport: 'solver' }, { manager: manager(), fetch: fakeFetch(() => { calls++; return Response.json({ status: 'ok', solution: { response: challenge, url: 'https://stackoverflow.com/questions/42', status: 200 } }); }) });
  for (let i = 0; i < 2; i++) await assert.rejects(transport.get('https://stackoverflow.com/questions/42'), { code: 'CHALLENGE_UNRESOLVED' });
  assert.equal(calls, 2); assert.equal(transport.status().cacheEntries, 0);
  await transport.close();
});

test('redirect destinations are validated before any subsequent HTTP request', async () => {
  let calls = 0;
  const transport = new HtmlTransport(config(), { manager: manager(), fetch: fakeFetch(() => { calls++; return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:9999/private' } }); }) });
  await assert.rejects(transport.get('https://stackoverflow.com/questions/42'), { code: 'UNSAFE_REDIRECT' });
  assert.equal(calls, 1); await transport.close();
});

test('solver final URLs cannot escape the fixed origin or enter write routes', async () => {
  const transport = new HtmlTransport({ ...config(), transport: 'solver' }, { manager: manager(), fetch: fakeFetch(() => Response.json({ status: 'ok', solution: { response: '<html>hello</html>', url: 'https://stackoverflow.com/posts/42/vote/2', status: 200 } })) });
  await assert.rejects(transport.get('https://stackoverflow.com/questions/42'), { code: 'UNSAFE_REDIRECT' });
  await transport.close();
});

test('429 establishes a shared cooldown and preserves Retry-After', async () => {
  let calls = 0;
  const transport = new HtmlTransport(config(), { manager: manager(), fetch: fakeFetch(() => { calls++; return doc('rate limited', 429, { 'retry-after': '3' }); }) });
  await assert.rejects(transport.get('https://stackoverflow.com/questions/42'), error => (error as any).code === 'RATE_LIMITED' && (error as any).details.retryAfterMs === 3000);
  await assert.rejects(transport.get('https://stackoverflow.com/questions/43'), { code: 'RATE_LIMITED' });
  assert.equal(calls, 1); await transport.close();
});

test('streamed response bytes are capped even without Content-Length', async () => {
  const transport = new HtmlTransport({ ...config(), maxResponseBytes: 1024 }, { manager: manager(), fetch: fakeFetch(() => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(700)); controller.enqueue(new Uint8Array(700)); controller.close(); } }), { headers: { 'content-type': 'text/html' } })) });
  await assert.rejects(transport.get('https://stackoverflow.com/questions/42'), { code: 'RESPONSE_TOO_LARGE' });
  await transport.close();
});

test('unsupported content and empty documents remain typed failures', async () => {
  for (const [response, code] of [[Response.json({ a: 1 }), 'UNEXPECTED_CONTENT'], [doc(''), 'EMPTY_RESPONSE']] as const) {
    const transport = new HtmlTransport(config(), { manager: manager(), fetch: fakeFetch(() => response) });
    await assert.rejects(transport.get('https://stackoverflow.com/questions/42'), { code }); await transport.close();
  }
});

test('cancelled queue entries never start and active I/O is abortable', async () => {
  let started = 0;
  const transport = new HtmlTransport(config(), { manager: manager(), fetch: fakeFetch(async (_url, init) => { started++; return new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('native abort')), { once: true })); }) });
  const firstAbort = new AbortController(), secondAbort = new AbortController();
  const first = transport.get('https://stackoverflow.com/questions/42', { signal: firstAbort.signal });
  const second = transport.get('https://stackoverflow.com/questions/43', { signal: secondAbort.signal });
  secondAbort.abort(); await assert.rejects(second, { code: 'CANCELLED' });
  firstAbort.abort(); await assert.rejects(first, { code: 'CANCELLED' });
  await transport.close(); assert.equal(started, 1);
});

test('admission deadlines include queue wait and cap pending reads', async () => {
  let started = 0;
  const transport = new HtmlTransport({ ...config(), operationTimeoutMs: 40 }, { manager: manager(), fetch: fakeFetch(async () => { started++; return new Promise(() => {}); }) });
  const pending = Array.from({ length: 32 }, (_, i) => transport.get('https://stackoverflow.com/questions/' + (i + 1)).catch(error => error));
  await assert.rejects(transport.get('https://stackoverflow.com/questions/99'), { code: 'CLIENT_BUSY' });
  const errors = await Promise.all(pending);
  assert.ok(errors.every(error => error.code === 'OPERATION_TIMEOUT'));
  assert.ok(started < 32, 'expired queued reads must not issue new requests');
  await transport.close();
});

test('LRU cache is bounded by entries and bytes; diagnostics redact arbitrary errors', async () => {
  const transport = new HtmlTransport({ ...config(), maxCacheEntries: 1, maxCacheBytes: 2048 }, { manager: manager(), fetch: fakeFetch(() => doc()) });
  await transport.get('https://stackoverflow.com/questions/42'); await transport.get('https://stackoverflow.com/questions/43');
  assert.equal(transport.status().cacheEntries, 1); assert.ok(transport.status().cacheBytes <= 2048);
  assert.ok(!JSON.stringify(errorPayload(new Error('secret-token'))).includes('secret-token'));
  await transport.close(); await assert.rejects(transport.get('https://stackoverflow.com/questions/43'), { code: 'TRANSPORT_CLOSED' });
});

test('feeds remain genuine XML documents with observed source status', async () => {
  const transport = new HtmlTransport(config(), { manager: manager(), fetch: fakeFetch(() => new Response('<feed><entry/></feed>', { headers: { 'content-type': 'application/atom+xml' } })) });
  const result = await transport.get('https://stackoverflow.com/feeds/tag/python');
  assert.equal(result.httpStatus, 200); assert.equal(result.html, '<feed><entry/></feed>'); await transport.close();
});

test('native verification redirects trigger helper fallback without fetching verification tokens', async () => {
  const fetched: string[] = [];
  const transport = new HtmlTransport(config(), { manager: manager(), fetch: fakeFetch(url => {
    fetched.push(url);
    return url.includes('127.0.0.1') ? Response.json({ status: 'ok', solution: { response: '<html>real search</html>', url: 'https://stackoverflow.com/search?q=python', status: 200 } }) : new Response(null, { status: 302, headers: { location: '/nocaptcha?s=private-challenge-token' } });
  }) });
  assert.equal((await transport.get('https://stackoverflow.com/search?q=python')).transport, 'solver_html');
  assert.ok(fetched.every(url => !url.includes('private-challenge-token'))); await transport.close();
});
