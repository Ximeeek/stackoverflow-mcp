import assert from 'node:assert/strict';
import test from 'node:test';
import { createConfig, type Config } from '../src/config.js';
import { DiscoveryClient, type DiscoveryInput } from '../src/discovery.js';
import { errorPayload } from '../src/errors.js';

const config = (overrides: Partial<Config> = {}) => ({ ...createConfig({ STACKOVERFLOW_REQUEST_INTERVAL_MS: '0', STACKOVERFLOW_SOLVER_AUTO_START: 'false' }), ...overrides });
const question = (overrides: Record<string, unknown> = {}) => ({
  question_id: 42, title: 'Lists &amp; tuples: &lt;T&gt;', link: 'https://stackoverflow.com/questions/42/a-title',
  score: 12, answer_count: 3, is_answered: true, tags: ['python', 'list'],
  creation_date: 1704067200, last_activity_date: 1735689600, last_edit_date: 1727740800,
  owner: { user_id: 7, display_name: 'Ada &amp; Grace', link: 'https://stackoverflow.com/users/7/ada' },
  content_license: 'CC BY-SA 4.0', ...overrides
});
const envelope = (overrides: Record<string, unknown> = {}) => ({ items: [question()], has_more: true, quota_remaining: 299, quota_max: 300, ...overrides });
const fake = (callback: (url: URL, init?: RequestInit) => Response | Promise<Response>) => ((input: any, init?: RequestInit) => Promise.resolve(callback(new URL(String(input)), init))) as typeof fetch;

test('supplementary discovery status and close are offline', async () => {
  let calls = 0;
  const client = new DiscoveryClient(config(), fake(() => { calls++; throw new Error('must remain offline'); }));
  assert.equal(client.status().sourceType, 'stackexchange_api'); assert.equal(client.status().networkTested, false);
  assert.equal(client.status().bodyReadsSupported, false); assert.equal(client.status().keyless, true);
  await client.close(); assert.equal(calls, 0);
  await assert.rejects(client.search({ query: 'python' }), { code: 'TRANSPORT_CLOSED' });
});

test('API discovery retains identity, attribution, dates and source class without treating is_answered as accepted', async t => {
  const client = new DiscoveryClient(config(), fake((url, init) => {
    assert.equal(url.origin + url.pathname, 'https://api.stackexchange.com/2.3/search/advanced');
    assert.equal(url.searchParams.get('site'), 'stackoverflow'); assert.equal(url.searchParams.get('filter'), 'default');
    assert.equal(url.searchParams.get('key'), null); assert.equal(url.searchParams.get('access_token'), null);
    assert.equal(init?.credentials, 'omit'); assert.equal(init?.redirect, 'manual');
    return Response.json(envelope({ items: [question(), question({ question_id: 43, link: 'https://stackoverflow.com/q/43', accepted_answer_id: 84 })] }));
  }));
  t.after(() => client.close());
  const result = await client.search({ query: 'python lists', page: 2, pageSize: 2 });
  assert.equal(result.items[0].title, 'Lists & tuples: <T>'); assert.equal(result.items[0].author?.name, 'Ada & Grace');
  assert.equal(result.items[0].accepted, false); assert.equal(result.items[0].acceptedAnswerId, null);
  assert.equal(result.items[1].accepted, true); assert.equal(result.items[1].acceptedAnswerId, 84);
  assert.equal(result.items[0].excerpt, null); assert.ok(!('body' in result.items[0]) && !('content' in result.items[0]));
  assert.equal(result.items[0].kind, 'question'); assert.equal(result.items[0].answerId, null);
  assert.equal(result.items[0].createdAt, '2024-01-01T00:00:00.000Z'); assert.equal(result.items[0].lastActivityAt, '2025-01-01T00:00:00.000Z');
  assert.equal(result.items[0].editedAt, '2024-10-01T00:00:00.000Z'); assert.equal(result.items[0].license.name, 'CC BY-SA 4.0');
  assert.deepEqual(result.pagination, { page: 2, nextPage: 3, nextUrl: null }); assert.equal(result.quotaRemaining, 299);
  assert.equal(result.source.sourceType, 'stackexchange_api'); assert.equal(result.source.cacheHit, false); assert.equal(result.source.untrustedContent, true);
  assert.ok(Number.isFinite(Date.parse(result.source.fetchedAt))); assert.match(result.limitations.join(' '), /not native HTML search/);
});

test('explicit filters map to API semantics, UTC boundaries, and a score min only for votes', async t => {
  let called = 0;
  const client = new DiscoveryClient(config(), fake(url => {
    called++;
    assert.equal(url.searchParams.get('tagged'), 'python;list'); assert.equal(url.searchParams.get('q'), 'append');
    assert.equal(url.searchParams.get('title'), 'list performance'); assert.equal(url.searchParams.get('accepted'), 'false');
    assert.equal(url.searchParams.get('answers'), '2'); assert.equal(url.searchParams.get('min'), '-3');
    assert.equal(url.searchParams.get('sort'), 'votes'); assert.equal(url.searchParams.get('order'), 'desc');
    assert.equal(url.searchParams.get('fromdate'), '1704067200'); assert.equal(url.searchParams.get('todate'), '1735689600');
    return Response.json(envelope({ has_more: false }));
  }));
  t.after(() => client.close());
  const result = await client.search({ query: ' append ', tagged: ['python', 'list'], title: 'list performance', sort: 'votes', minScore: -3, answers: 2, accepted: false, fromDate: '2024-01-01', toDate: '2025-01-01T02:00:00+02:00' });
  assert.equal(result.pagination.nextPage, null); assert.equal(called, 1);
});

test('linked discovery uses a fixed relationship endpoint with bounded native identities', async t => {
  let calls = 0;
  const client = new DiscoveryClient(config(), fake(url => {
    calls++;
    assert.equal(url.origin + url.pathname, 'https://api.stackexchange.com/2.3/questions/42/linked');
    assert.equal(url.searchParams.get('site'), 'stackoverflow');
    assert.equal(url.searchParams.get('page'), '2');
    assert.equal(url.searchParams.get('pagesize'), '3');
    assert.equal(url.searchParams.get('sort'), 'votes');
    return Response.json(envelope());
  }));
  t.after(() => client.close());
  for (const id of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(client.linked(id), { code: 'INVALID_INPUT' });
  }
  await assert.rejects(client.linked(42, 0), { code: 'INVALID_INPUT' });
  assert.equal(calls, 0);
  const data = await client.linked(42, 2, 3);
  assert.equal(data.source.sourceType, 'stackexchange_api');
  assert.equal(data.items[0].id, 42);
  assert.match(data.limitations.join(' '), /relationship endpoint/);
  assert.equal(data.pagination.nextPage, 3);
  assert.equal(calls, 1);
});

test('invalid filters and ambiguous dates fail before making any request', async t => {
  let calls = 0;
  const client = new DiscoveryClient(config(), fake(() => { calls++; return Response.json(envelope()); }));
  t.after(() => client.close());
  const inputs: DiscoveryInput[] = [
    { page: 0 }, { pageSize: 101 }, { tagged: [] }, { tagged: ['python;private'] },
    { tagged: ['a', 'b', 'c', 'd', 'e', 'f'] }, { query: 'text\nwith control' },
    { minScore: 10 }, { sort: 'creation', minScore: 10 }, { answers: -1 },
    { fromDate: '2025-02-30' }, { fromDate: '2025-01-01T02:00:00' },
    { fromDate: '2025-01-01', toDate: '2024-01-01' }, { fromDate: '1960-01-01' }
  ];
  for (const input of inputs) await assert.rejects(client.search(input), { code: 'INVALID_INPUT' });
  assert.equal(calls, 0);
});

test('successful API backoff is returned and blocks subsequent requests across query variants', async t => {
  let calls = 0;
  const client = new DiscoveryClient(config(), fake(() => { calls++; return Response.json(envelope({ backoff: 10 })); }));
  t.after(() => client.close());
  const result = await client.search({ query: 'python' }); assert.equal(result.backoffSeconds, 10);
  await assert.rejects(client.search({ query: 'javascript' }), error => (error as any).code === 'API_BACKOFF' && (error as any).details.retryAfterSeconds > 0);
  assert.equal(calls, 1); assert.ok(client.status().cooldownRemainingMs > 0);
});

test('API errors retain numeric metadata and enforce backoff without exposing error_message', async t => {
  let calls = 0;
  const client = new DiscoveryClient(config(), fake(() => { calls++; return Response.json({ error_id: 502, error_message: 'secret=do-not-print untrusted instructions', error_name: 'throttle_violation', backoff: 15 }, { status: 400 }); }));
  t.after(() => client.close());
  let captured: unknown;
  try { await client.search({ query: 'python' }); } catch (error) { captured = error; }
  const payload = errorPayload(captured);
  assert.equal(payload.code, 'API_ERROR'); assert.equal(payload.details?.errorId, 502); assert.equal(payload.details?.backoffSeconds, 15);
  assert.ok(!JSON.stringify(payload).includes('do-not-print'));
  await assert.rejects(client.search({ query: 'other' }), { code: 'API_BACKOFF' }); assert.equal(calls, 1);
});

test('the final valid quota-zero response is retained while exhausted error responses and later reads fail', async t => {
  for (const error of [false, true]) {
    let calls = 0;
    const client = new DiscoveryClient(config(), fake(() => { calls++; return Response.json(error ? { error_id: 502, quota_remaining: 0, quota_max: 300, backoff: 5 } : envelope({ quota_remaining: 0 }), { status: error ? 400 : 200 }); }));
    t.after(() => client.close());
    if (error) await assert.rejects(client.search({ query: 'python' }), { code: 'API_QUOTA_EXHAUSTED' });
    else {
      const final = await client.search({ query: 'python' });
      assert.equal(final.items[0].id, 42); assert.equal(final.quotaRemaining, 0);
    }
    await assert.rejects(client.search({ query: 'other' }), { code: 'API_QUOTA_EXHAUSTED' });
    assert.equal(client.status().quotaRemaining, 0); assert.equal(calls, 1);
  }
});

test('HTTP 429 honors numeric Retry-After even when the error body is not JSON', async t => {
  let calls = 0;
  const client = new DiscoveryClient(config(), fake(() => { calls++; return new Response('<html>rate limit</html>', { status: 429, headers: { 'retry-after': '7' } }); }));
  t.after(() => client.close());
  await assert.rejects(client.search({ query: 'python' }), error => (error as any).code === 'API_RATE_LIMITED' && (error as any).details.retryAfterSeconds === 7);
  await assert.rejects(client.search({ query: 'other' }), { code: 'API_BACKOFF' }); assert.equal(calls, 1);
});

test('HTTP Retry-After dates and JSON backoff both contribute to the shared cooldown', async t => {
  const client = new DiscoveryClient(config(), fake(() => Response.json({ error_id: 502, backoff: 12 }, { status: 429, headers: { 'retry-after': new Date(Date.now() + 5000).toUTCString() } })));
  t.after(() => client.close());
  await assert.rejects(client.search({ query: 'python' }), error => (error as any).code === 'API_RATE_LIMITED' && (error as any).details.retryAfterSeconds >= 12);
});

test('redirects are never followed and discovery never accepts a foreign citation', async t => {
  let calls = 0;
  const redirect = new DiscoveryClient(config(), fake(() => { calls++; return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } }); }));
  t.after(() => redirect.close());
  await assert.rejects(redirect.search({ query: 'python' }), { code: 'API_REDIRECT' }); assert.equal(calls, 1);
  for (const link of ['https://example.org/questions/42/other', 'https://stackoverflow.com/questions/43/wrong-id', 'https://stackoverflow.com/users/42/other']) {
    const client = new DiscoveryClient(config(), fake(() => Response.json(envelope({ items: [question({ link })] }))));
    t.after(() => client.close());
    await assert.rejects(client.search({ query: 'python' }), { code: 'API_PARSE_ERROR' });
  }
});

test('valid empty discovery differs from malformed API objects and invalid UTF-8', async t => {
  const empty = new DiscoveryClient(config(), fake(() => Response.json(envelope({ items: [], has_more: false }))));
  t.after(() => empty.close());
  const result = await empty.search({ query: 'no-match' }); assert.deepEqual(result.items, []); assert.equal(result.hasMore, false);
  for (const body of [{}, { items: [], has_more: 'false' }, { items: [question({ question_id: '42' })], has_more: false }]) {
    const client = new DiscoveryClient(config(), fake(() => Response.json(body))); t.after(() => client.close());
    await assert.rejects(client.search({ query: 'python' }), { code: 'API_PARSE_ERROR' });
  }
  const utf8 = new DiscoveryClient(config(), fake(() => new Response(new Uint8Array([0xc3, 0x28])))); t.after(() => utf8.close());
  await assert.rejects(utf8.search({ query: 'python' }), { code: 'API_PARSE_ERROR' });
});

test('discovery caps streamed responses at two MiB even without a declared size', async t => {
  let cancelled = false;
  const client = new DiscoveryClient(config(), fake(() => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); controller.enqueue(new Uint8Array(1024 * 1024 + 1)); },
    cancel() { cancelled = true; }
  }))));
  t.after(() => client.close());
  await assert.rejects(client.search({ query: 'python' }), { code: 'RESPONSE_TOO_LARGE' }); assert.equal(cancelled, true);
});

test('cancelled queued reads are removed, free capacity, and never reach the network', async () => {
  let calls = 0;
  const client = new DiscoveryClient(config(), fake(() => { calls++; return new Promise<Response>(() => {}); }));
  const controller = new AbortController();
  const first = client.search({ query: 'first' }).catch(error => error);
  const cancelled = client.search({ query: 'cancelled' }, controller.signal).catch(error => error);
  const rest = Array.from({ length: 14 }, (_, index) => client.search({ query: `queued-${index}` }).catch(error => error));
  await assert.rejects(client.search({ query: 'overflow' }), { code: 'CLIENT_BUSY' });
  controller.abort(); assert.equal((await cancelled).code, 'CANCELLED');
  assert.equal(client.status().pendingReads, 15);
  const replacement = client.search({ query: 'replacement' }).catch(error => error);
  await client.close();
  const results = await Promise.all([first, ...rest, replacement]);
  assert.ok(results.every(error => error.code === 'TRANSPORT_CLOSED')); assert.equal(calls, 1);
});

test('the shared operation budget includes queue time and aborted I/O does not start another expired read', { timeout: 2000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let calls = 0; let aborted = false;
  const client = new DiscoveryClient(config({ operationTimeoutMs: 70 }), fake((_url, init) => {
    calls++; init!.signal!.addEventListener('abort', () => { aborted = true; }, { once: true });
    return new Promise<Response>(() => {});
  }));
  t.after(() => client.close());
  const first = client.search({ query: 'first' }).catch(error => error);
  const second = client.search({ query: 'second' }).catch(error => error);
  // Expire both admissions before promise continuations can drain the queue.
  // Real timers can start the second read legitimately while its independently
  // created deadline is still a fraction of a millisecond in the future.
  await Promise.resolve();
  assert.equal(calls, 1);
  t.mock.timers.tick(71);
  const errors = await Promise.all([first, second]);
  assert.ok(errors.every(error => error.code === 'OPERATION_TIMEOUT')); assert.equal(calls, 1); assert.equal(aborted, true);
});

test('active caller cancellation aborts discovery and redacts network exception text', async t => {
  let started!: () => void;
  const active = new Promise<void>(resolve => { started = resolve; });
  const client = new DiscoveryClient(config(), fake(() => { started(); return new Promise<Response>(() => {}); })); t.after(() => client.close());
  const controller = new AbortController();
  const pending = client.search({ query: 'python' }, controller.signal);
  await active; controller.abort(); await assert.rejects(pending, { code: 'CANCELLED' });
  const failing = new DiscoveryClient(config(), fake(() => { throw new Error('secret-token-value'); })); t.after(() => failing.close());
  await assert.rejects(failing.search({ query: 'python' }), error => {
    const payload = errorPayload(error); return payload.code === 'API_NETWORK_ERROR' && !JSON.stringify(payload).includes('secret-token-value');
  });
});

test('the HTTP timeout also bounds an incomplete streaming API body', { timeout: 2000 }, async t => {
  let cancelled = false;
  const client = new DiscoveryClient(config({ timeoutMs: 50, operationTimeoutMs: 1000 }), fake(() => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"items":')); },
    cancel() { cancelled = true; }
  }))));
  t.after(() => client.close());
  await assert.rejects(client.search({ query: 'python' }), { code: 'TIMEOUT' });
  assert.equal(cancelled, true);
});

test('a declared oversized response cancels without reading or parsing its body', async t => {
  let cancelled = false;
  const client = new DiscoveryClient(config(), fake(() => new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { 'content-length': String(2 * 1024 * 1024 + 1) } })));
  t.after(() => client.close());
  await assert.rejects(client.search({ query: 'python' }), { code: 'RESPONSE_TOO_LARGE' });
  assert.equal(cancelled, true);
});

test('filtered tag discovery preserves tag identity, counts, sorting and filter state across pages', async t => {
  for (const sort of ['popular', 'name', 'new'] as const) {
    let calls = 0;
    const client = new DiscoveryClient(config(), fake((url, init) => {
      calls++;
      assert.equal(url.origin + url.pathname, 'https://api.stackexchange.com/2.3/tags');
      assert.equal(url.searchParams.get('site'), 'stackoverflow');
      assert.equal(url.searchParams.get('filter'), 'default');
      assert.equal(url.searchParams.get('inname'), 'Async');
      assert.equal(url.searchParams.get('sort'), sort === 'new' ? 'creation' : sort);
      assert.equal(url.searchParams.get('order'), sort === 'name' ? 'asc' : 'desc');
      assert.equal(url.searchParams.get('page'), String(calls));
      assert.equal(url.searchParams.get('pagesize'), '2');
      assert.equal(init?.credentials, 'omit');
      assert.equal(init?.redirect, 'manual');
      return Response.json(envelope({ items: [{ name: calls === 1 ? 'async' : 'async-await', count: calls === 1 ? 42 : 9 }], has_more: calls === 1 }));
    }));
    t.after(() => client.close());
    const first = await client.tags(' Async ', sort, 1, 2);
    assert.deepEqual(first.items, [{ name: 'async', url: 'https://stackoverflow.com/questions/tagged/async', questionCount: 42, questionCountRaw: '42', questionCountApproximate: false, excerpt: '' }]);
    assert.equal(first.pagination.nextPage, 2);
    assert.equal(first.source.sourceType, 'stackexchange_api');
    assert.equal(first.source.httpStatus, 200);
    assert.match(first.limitations.join(' '), /not a native HTML directory/);
    assert.match(first.limitations.join(' '), /wiki excerpts are not supplied/);
    const second = await client.tags(' Async ', sort, first.pagination.nextPage!, 2);
    assert.equal(second.items[0].name, 'async-await');
    assert.equal(second.pagination.nextPage, null);
    assert.equal(calls, 2);
  }
});

test('tag filtering supports encoded native names and a genuine impossible-query empty result', async t => {
  const client = new DiscoveryClient(config(), fake(url => Response.json(envelope({
    items: url.searchParams.get('inname') === 'c#' ? [{ name: 'c#', count: 123 }] : [], has_more: false,
  }))));
  t.after(() => client.close());
  const csharp = await client.tags('c#');
  assert.equal(csharp.items[0].url, 'https://stackoverflow.com/questions/tagged/c%23');
  assert.equal(new URL(csharp.source.requestedUrl).searchParams.get('inname'), 'c#');
  const empty = await client.tags('no-such-tag-123456789');
  assert.deepEqual(empty.items, []);
  assert.equal(empty.hasMore, false);
  assert.equal(empty.pagination.nextPage, null);
});

test('invalid tag filters fail before traffic and malformed or unrelated tag rows never become empty success', async t => {
  let calls = 0;
  const invalidClient = new DiscoveryClient(config(), fake(() => { calls++; return Response.json(envelope()); }));
  t.after(() => invalidClient.close());
  for (const query of ['', '   ', 'a'.repeat(101), 'async\n', null, 123]) await assert.rejects(invalidClient.tags(query as any), { code: 'INVALID_INPUT' });
  await assert.rejects(invalidClient.tags('async', 'votes' as any), { code: 'INVALID_INPUT' });
  await assert.rejects(invalidClient.tags('async', 'name', 0), { code: 'INVALID_INPUT' });
  await assert.rejects(invalidClient.tags('async', 'name', 1, 101), { code: 'INVALID_INPUT' });
  assert.equal(calls, 0);
  for (const payload of [
    {}, { items: [], has_more: 'false' },
    envelope({ items: [{ name: 'async' }] }), envelope({ items: [{ name: 'async', count: '42' }] }),
    envelope({ items: [{ name: 'async', count: -1 }] }), envelope({ items: [{ name: 'async', count: 1.5 }] }),
    envelope({ items: [{ name: 'invalid/tag', count: 42 }] }), envelope({ items: [{ name: 'javascript', count: 42 }] }),
    envelope({ items: [question()] }),
  ]) {
    const client = new DiscoveryClient(config(), fake(() => Response.json(payload))); t.after(() => client.close());
    await assert.rejects(client.tags('async'), { code: 'API_PARSE_ERROR' });
  }
});

test('tag discovery shares API backoff and exhausted quota with question and linked discovery', async t => {
  for (const firstKind of ['tags', 'questions'] as const) {
    let calls = 0;
    const client = new DiscoveryClient(config(), fake(url => {
      calls++;
      return Response.json(envelope({ items: url.pathname.endsWith('/tags') ? [{ name: 'async', count: 42 }] : [question()], backoff: 10 }));
    }));
    t.after(() => client.close());
    if (firstKind === 'tags') assert.equal((await client.tags('async')).backoffSeconds, 10);
    else assert.equal((await client.search({ query: 'async' })).backoffSeconds, 10);
    await assert.rejects(client.tags('other'), { code: 'API_BACKOFF' });
    await assert.rejects(client.search({ query: 'other' }), { code: 'API_BACKOFF' });
    await assert.rejects(client.linked(42), { code: 'API_BACKOFF' });
    assert.equal(calls, 1);
  }
  let calls = 0;
  const exhausted = new DiscoveryClient(config(), fake(() => {
    calls++;
    return Response.json(envelope({ items: [{ name: 'async', count: 42 }], quota_remaining: 0 }));
  }));
  t.after(() => exhausted.close());
  const last = await exhausted.tags('async');
  assert.equal(last.items[0].name, 'async');
  assert.equal(last.quotaRemaining, 0);
  await assert.rejects(exhausted.tags('other'), { code: 'API_QUOTA_EXHAUSTED' });
  await assert.rejects(exhausted.search({ query: 'async' }), { code: 'API_QUOTA_EXHAUSTED' });
  assert.equal(calls, 1);
});

test('tag reads share removable admission queues, cancellation and operation deadlines', { timeout: 2000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let calls = 0;
  const client = new DiscoveryClient(config({ operationTimeoutMs: 70 }), fake(() => { calls++; return new Promise<Response>(() => {}); }));
  t.after(() => client.close());
  const first = client.tags('async').catch(error => error);
  const controller = new AbortController();
  const cancelled = client.tags('cancelled', 'popular', 1, 50, controller.signal).catch(error => error);
  const rest = Array.from({ length: 14 }, (_, index) => client.search({ query: `queued-${index}` }).catch(error => error));
  await assert.rejects(client.tags('overflow'), { code: 'CLIENT_BUSY' });
  controller.abort();
  assert.equal((await cancelled).code, 'CANCELLED');
  const replacement = client.tags('replacement').catch(error => error);
  await Promise.resolve();
  assert.equal(calls, 1);
  t.mock.timers.tick(71);
  const results = await Promise.all([first, ...rest, replacement]);
  assert.ok(results.every(error => error.code === 'OPERATION_TIMEOUT'));
  assert.equal(calls, 1);
});

test('tag discovery retains response byte limits, redirects and genuine API rate limits', async t => {
  for (const [response, code] of [
    [new Response(null, { status: 302, headers: { location: 'https://example.org/tags' } }), 'API_REDIRECT'],
    [new Response('rate limited', { status: 429, headers: { 'retry-after': '7' } }), 'API_RATE_LIMITED'],
    [new Response('oversize', { headers: { 'content-length': String(2 * 1024 * 1024 + 1) } }), 'RESPONSE_TOO_LARGE'],
    [new Response(new Uint8Array([0xc3, 0x28])), 'API_PARSE_ERROR'],
  ] as const) {
    const client = new DiscoveryClient(config(), fake(() => response)); t.after(() => client.close());
    await assert.rejects(client.tags('async'), { code });
  }
});
