import assert from 'node:assert/strict';
import test from 'node:test';
import { createConfig } from '../src/config.js';
import { HtmlTransport } from '../src/transport.js';
import { DiscoveryClient } from '../src/discovery.js';
import { StackOverflowClient } from '../src/service.js';

function harness(items: { name: string; count: number }[], hasMore = false) {
  const config = createConfig({ STACKOVERFLOW_TRANSPORT: 'http', STACKOVERFLOW_SOLVER_AUTO_START: 'false', STACKOVERFLOW_REQUEST_INTERVAL_MS: '0' });
  const apiRequests: URL[] = [];
  let nativeRequests = 0;
  const transport = new HtmlTransport(config, { fetch: (async () => {
    nativeRequests++;
    return new Response('<div class="js-tag-cell"><a class="post-tag" href="/questions/tagged/python">python</a><div class="fs-caption">1 question</div></div>', { headers: { 'content-type': 'text/html' } });
  }) as typeof fetch });
  const discovery = new DiscoveryClient(config, (async (input: unknown) => {
    apiRequests.push(new URL(String(input)));
    return new Response(JSON.stringify({ items, has_more: hasMore, quota_remaining: 200, quota_max: 300 }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch);
  return { client: new StackOverflowClient(config, transport, discovery), apiRequests, nativeRequests: () => nativeRequests };
}

test('SO-02 tag filters use official inname discovery and preserve query across API and local windows', async t => {
  const h = harness([{ name: 'async-await', count: 40000 }, { name: 'asynchronous', count: 60000 }], true);
  t.after(() => h.client.close());
  const first: any = await h.client.execute('list_tags', { query: 'async', sort: 'name', maxItems: 1, page: 2 });
  assert.equal(first.method, 'official_api_tag_filter');
  assert.equal(first.source.sourceType, 'stackexchange_api');
  assert.equal(first.nativeSemanticsEquivalent, false);
  assert.equal(first.items[0].name, 'async-await');
  assert.equal(first.items[0].questionCount, 40000);
  assert.equal(first.items[0].excerpt, '');
  assert.equal(first.coverage.nextOffset, 1);
  assert.equal(first.pagination.nextPage, 3);
  assert.equal(first.coverage.exhaustive, false);
  const second: any = await h.client.execute('list_tags', { query: 'async', sort: 'name', maxItems: 1, itemOffset: 1, page: 2 });
  assert.equal(second.items[0].name, 'asynchronous');
  assert.equal(h.nativeRequests(), 0);
  assert.ok(h.apiRequests.every(url => url.pathname === '/2.3/tags' && url.searchParams.get('inname') === 'async'
    && url.searchParams.get('page') === '2' && url.searchParams.get('sort') === 'name' && url.searchParams.get('order') === 'asc'));
});

test('SO-02 impossible tag query returns a genuine filtered empty API page', async t => {
  const h = harness([]);
  t.after(() => h.client.close());
  const data: any = await h.client.execute('list_tags', { query: 'xim3k-no-such-tag-6049138', sort: 'popular' });
  assert.deepEqual(data.items, []);
  assert.equal(data.coverage.availableInDocument, 0);
  assert.equal(data.pagination.nextPage, null);
  assert.equal(data.filterAssurance, 'official_api_inname');
  assert.equal(h.apiRequests[0]!.searchParams.get('inname'), 'xim3k-no-such-tag-6049138');
  assert.equal(h.nativeRequests(), 0);
});

test('SO-02 ignored filters cannot turn unrelated API tags into successful research results', async t => {
  const h = harness([{ name: 'python', count: 123 }]);
  t.after(() => h.client.close());
  await assert.rejects(h.client.execute('list_tags', { query: 'async' }), { code: 'API_PARSE_ERROR' });
});

test('unfiltered tag discovery retains native excerpts and counts without API traffic', async t => {
  const h = harness([]);
  t.after(() => h.client.close());
  const data: any = await h.client.execute('list_tags');
  assert.equal(data.method, 'native_html_tag_listing');
  assert.equal(data.source.sourceType, 'native_html');
  assert.equal(data.items[0].name, 'python');
  assert.equal(data.items[0].questionCount, 1);
  assert.equal(h.apiRequests.length, 0);
  assert.equal(h.nativeRequests(), 1);
});
