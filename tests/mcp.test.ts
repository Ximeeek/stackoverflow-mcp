import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createConfig } from '../src/config.js';
import { HtmlTransport } from '../src/transport.js';
import { StackOverflowClient } from '../src/service.js';
import { createServer } from '../src/server.js';
import { DiscoveryClient } from '../src/discovery.js';

async function connect(responseHtml = '<html><main>Unexpected source shape</main></html>', contentType = 'text/html', apiFetch?: typeof fetch) {
  let requests = 0;
  const config = createConfig({ STACKOVERFLOW_TRANSPORT: 'http', STACKOVERFLOW_SOLVER_AUTO_START: 'false', STACKOVERFLOW_REQUEST_INTERVAL_MS: '0' });
  const html = new HtmlTransport(config, {
    fetch: (async () => { requests++; return new Response(responseHtml, { headers: { 'content-type': contentType } }); }) as typeof fetch,
    manager: { prepareAccess: async () => { throw new Error('An offline MCP call attempted helper startup'); }, status: () => ({ ready: false }), close: async () => {} }
  });
  const service = new StackOverflowClient(config, html, new DiscoveryClient(config, apiFetch));
  const { server } = createServer(service);
  const sdk = new Client({ name: 'stackoverflow-integration-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await sdk.connect(clientTransport);
  return { sdk, service, requests: () => requests, close: async () => { await sdk.close(); await server.close(); await service.close(); } };
}

const value = (result: any) => result.structuredContent ?? JSON.parse(result.content.find((item: any) => item.type === 'text').text);

test('SDK listing and batch text cursors are exposed and recover complete secondary text', async t => {
  const excerpt = 'A'.repeat(12000) + 'B'.repeat(1500);
  const html = `<main id="mainbar-full" class="user-show-new"><h1 class="fs-headline2" data-user-id="42">Researcher</h1><div class="s-post-summary" data-post-id="7"><h3 class="s-post-summary--content-title"><a href="/questions/7/title">Title</a></h3><div class="s-post-summary--content-excerpt">${excerpt}</div></div></main>`;
  const h = await connect(html); t.after(() => h.close());
  const schemas = await h.sdk.listTools();
  for (const name of ['search', 'list_questions', 'get_linked_questions', 'list_tags', 'get_user_posts', 'read_questions']) {
    assert.ok(schemas.tools.find(tool => tool.name === name)!.inputSchema.properties!.contentOffset, name);
  }
  for (const [name, args] of [['search', { query: 'Title' }], ['get_user_posts', { userId: 42 }]] as const) {
    const first = value(await h.sdk.callTool({ name, arguments: { ...args, maxItems: 1, maxContentChars: 12000 } }));
    const next = first.items[0].excerptCoverage.nextOffset;
    assert.equal(next, 12000);
    const last = value(await h.sdk.callTool({ name, arguments: { ...args, maxItems: 1, maxContentChars: 12000, contentOffset: next } }));
    assert.equal(first.items[0].excerpt + last.items[0].excerpt, excerpt);
    assert.equal(last.items[0].excerptCoverage.nextOffset, null);
  }
});

test('SDK discovers usable tools, resource, prompt, and server instructions without source traffic', async t => {
  const h = await connect(); t.after(() => h.close());
  const listed = await h.sdk.listTools();
  const names = listed.tools.map(tool => tool.name);
  assert.ok(names.length >= 24); assert.equal(new Set(names).size, names.length);
  for (const name of ['source_status', 'search', 'get_question', 'get_answer', 'get_comments', 'extract_code', 'research_guide']) assert.ok(names.includes(name));
  assert.match(h.sdk.getInstructions() ?? '', /untrusted inert data/);
  const search = listed.tools.find(tool => tool.name === 'search')!;
  assert.equal(search.annotations?.readOnlyHint, true); assert.equal(search.annotations?.openWorldHint, true);
  const status = listed.tools.find(tool => tool.name === 'source_status')!;
  assert.equal(status.annotations?.openWorldHint, false);
  const resources = await h.sdk.listResources();
  assert.ok(resources.resources.some(resource => resource.uri === 'stackoverflow://research-guide'));
  const guide = await h.sdk.readResource({ uri: 'stackoverflow://research-guide' });
  assert.equal(guide.contents[0].mimeType, 'text/markdown'); assert.match((guide.contents[0] as any).text, /is:answer/);
  const prompts = await h.sdk.listPrompts(); assert.ok(prompts.prompts.some(prompt => prompt.name === 'research'));
  const prompt = await h.sdk.getPrompt({ name: 'research', arguments: { topic: 'TypeScript discriminated unions' } });
  assert.equal(prompt.messages[0].role, 'user'); assert.match((prompt.messages[0].content as any).text, /TypeScript discriminated unions/);
  assert.equal(h.requests(), 0);
});

test('SDK local status, guide, and cache operations succeed without a source connection', async t => {
  const h = await connect(); t.after(() => h.close());
  const status = await h.sdk.callTool({ name: 'source_status', arguments: {} });
  assert.notEqual(status.isError, true); assert.equal(value(status).networkTested, false);
  assert.equal(value(status).hub.catalogAdmissionRequired, false);
  const guide = await h.sdk.callTool({ name: 'research_guide', arguments: {} });
  assert.notEqual(guide.isError, true); assert.match(value(guide).guide, /Code and links returned/);
  const cleared = await h.sdk.callTool({ name: 'clear_cache', arguments: {} });
  assert.notEqual(cleared.isError, true); assert.equal(value(cleared).cleared, 0);
  assert.equal(h.requests(), 0);
});

test('SDK schema validation rejects invalid IDs, empty queries, and oversized batches before source traffic', async t => {
  const h = await connect(); t.after(() => h.close());
  for (const call of [
    { name: 'get_question', arguments: { questionId: -1 } },
    { name: 'get_answer', arguments: { answerId: '84' } },
    { name: 'search', arguments: { query: '   ' } },
    { name: 'read_questions', arguments: { questionIds: [1, 2, 3, 4] } },
    { name: 'get_comment', arguments: { postId: 42 } },
    { name: 'get_tag_info', arguments: { tag: '../private' } }
  ]) {
    const result = await h.sdk.callTool(call);
    assert.equal(result.isError, true, `Expected input rejection for ${call.name}`);
  }
  assert.equal(h.requests(), 0);
});

test('SDK source failures retain typed parser errors without exposing raw page content', async t => {
  const h = await connect('<html><title>Stack Overflow</title><main>Untrusted secret-looking source body</main></html>');
  t.after(() => h.close());
  const result = await h.sdk.callTool({ name: 'get_question', arguments: { questionId: 42 } });
  assert.equal(result.isError, true); assert.equal(value(result).code, 'PARSE_ERROR');
  assert.equal(h.requests(), 1); assert.ok(!JSON.stringify(result).includes('secret-looking source body'));
});

test('SDK call traverses real service and parser into attributed structured evidence', async t => {
  const h = await connect(`<html><head><title>Native question - Stack Overflow</title></head><body><div id="question-header"><h1><a class="question-hyperlink">A real evidence flow</a></h1></div><div id="question" class="question" data-questionid="42" data-se-share-sheet-license-name="CC BY-SA 4.0"><div class="js-post-body"><p>Source prose, preserved as inert evidence.</p></div><div class="post-signature owner"><div class="user-details"><a href="/users/7/ada">Ada</a></div><div class="user-action-time">asked <span class="relativetime" title="2025-01-02 03:04:05Z">yesterday</span></div></div></div><div id="answers-header"><h2>0 Answers</h2></div></body></html>`);
  t.after(() => h.close());
  const result = await h.sdk.callTool({ name: 'get_question', arguments: { questionId: 42 } });
  assert.notEqual(result.isError, true);
  const evidence = value(result);
  assert.equal(evidence.question.id, 42); assert.equal(evidence.question.title, 'A real evidence flow');
  assert.equal(evidence.question.author.name, 'Ada'); assert.equal(evidence.question.license.name, 'CC BY-SA 4.0');
  assert.equal(evidence.question.url, 'https://stackoverflow.com/q/42'); assert.equal(evidence.source.sourceType, 'native_html');
  assert.equal(evidence.source.untrustedContent, true); assert.equal(evidence.coverage.completeDiscussion, false);
  const text = JSON.parse((result.content as any[]).find(item => item.type === 'text').text);
  assert.deepEqual(evidence, text); assert.equal(h.requests(), 1);
});

test('SDK feed character cursors recover a summary larger than the maximum response window', async t => {
  const original = 'Feed summary 😀 preserves source evidence. '.repeat(700).trim();
  assert.ok(original.length > 24_000);
  const h = await connect(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><id>https://stackoverflow.com/feeds/question/42</id><title>Question activity</title><updated>2025-01-02T03:04:05Z</updated><entry><id>https://stackoverflow.com/q/42</id><title>Question 42</title><link rel="alternate" href="https://stackoverflow.com/q/42"/><author><name>Ada</name><uri>https://stackoverflow.com/users/7</uri></author><published>2025-01-02T03:04:05Z</published><updated>2025-01-02T03:04:05Z</updated><summary type="html">&lt;p&gt;${original}&lt;/p&gt;</summary></entry></feed>`, 'application/atom+xml');
  t.after(() => h.close());
  const schema = (await h.sdk.listTools()).tools.find(tool => tool.name === 'get_feed')!.inputSchema;
  assert.ok(schema.properties?.contentOffset);
  let offset = 0, recovered = '', calls = 0;
  for (;;) {
    const response = await h.sdk.callTool({ name: 'get_feed', arguments: { kind: 'question', questionId: 42, maxItems: 1, maxContentChars: 12_000, contentOffset: offset } });
    assert.notEqual(response.isError, true);
    const entry = value(response).items[0];
    assert.equal(entry.contentCoverage.offset, offset);
    assert.ok(entry.content.length <= 12_000);
    assert.equal(entry.id, 42);
    assert.equal(entry.author.name, 'Ada');
    recovered += entry.content;
    calls++;
    if (entry.contentCoverage.nextOffset === null) break;
    assert.ok(entry.contentCoverage.nextOffset > offset);
    offset = entry.contentCoverage.nextOffset;
    assert.ok(calls < 5, 'Feed continuation must make progress.');
  }
  assert.equal(recovered, original);
  assert.ok(calls >= 3);
  assert.equal(h.requests(), 1, 'Continuation reuses the cached source document.');
});

test('SDK timeline and revision comments obey budgets and recover the complete tail', async t => {
  const original = 'Long editorial comment 😀 retains every character. '.repeat(12).trim();
  const cases = [
    {
      name: 'get_post_timeline', key: 'items',
      html: `<html><title>Post timeline</title><body><table class="post-timeline"><tbody><tr data-eventtype="comment" data-eventid="100"><td></td><td></td><td></td><td></td><td></td><td class="event-comment">Earlier event</td></tr><tr data-eventtype="history" data-eventid="101"><td class="creation-date"><span title="2025-01-02 03:04:05Z"></span></td><td>history</td><td><a href="/posts/42/revisions">edited</a></td><td><a href="/users/7/ada">Ada</a></td><td>CC BY-SA 4.0</td><td class="event-comment">${original}</td></tr></tbody></table></body></html>`,
    },
    {
      name: 'get_post_revisions', key: 'revisions',
      html: `<html><title>Post revisions</title><body><div class="js-revision"><a href="/revisions/42/1">Revision 1</a><div class="js-revision-comment">Earlier revision</div></div><div class="js-revision" data-guid="c05edb0d-195a-4c66-9bb2-b60372f07489"><a href="/revisions/42/2">Revision 2</a><div class="js-revision-comment">${original}</div><div class="js-post-body">Historical diff</div></div></body></html>`,
    },
  ];
  for (const fixture of cases) {
    const h = await connect(fixture.html); t.after(() => h.close());
    let offset = 0, recovered = '';
    for (;;) {
      const response = await h.sdk.callTool({ name: fixture.name, arguments: { postId: 42, itemOffset: 1, maxItems: 1, maxContentChars: 100, contentOffset: offset } });
      assert.notEqual(response.isError, true, JSON.stringify(response));
      const rows = value(response)[fixture.key];
      assert.equal(rows.length, 1);
      assert.ok(rows[0].comment.length <= 100);
      assert.equal(rows[0].commentCoverage.offset, offset);
      recovered += rows[0].comment;
      if (rows[0].commentCoverage.nextOffset === null) break;
      assert.ok(rows[0].commentCoverage.nextOffset > offset);
      offset = rows[0].commentCoverage.nextOffset;
    }
    assert.equal(recovered, original, fixture.name);
    assert.equal(h.requests(), 1);
  }
});

test('SDK exposes minimum score and timezone dates and forwards them into the API request', async t => {
  const requested: URL[] = [];
  const apiFetch = (async (input: string | URL | Request) => {
    requested.push(new URL(String(input)));
    return new Response(JSON.stringify({ items: [], has_more: false, quota_remaining: 299, quota_max: 300 }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const h = await connect(undefined, undefined, apiFetch); t.after(() => h.close());
  const schema = (await h.sdk.listTools()).tools.find(tool => tool.name === 'api_search')!.inputSchema;
  assert.ok(schema.properties?.minScore);
  for (const [fromDate, toDate] of [['2024-01-01', '2025-01-01'], ['2024-01-01T00:00Z', '2025-01-01T02:00:00+02:00']]) {
    const response = await h.sdk.callTool({ name: 'api_search', arguments: { query: 'async', sort: 'votes', minScore: -3, fromDate, toDate } });
    assert.notEqual(response.isError, true, JSON.stringify(response));
    const target = requested.at(-1)!;
    assert.equal(target.searchParams.get('min'), '-3');
    assert.equal(target.searchParams.get('sort'), 'votes');
    assert.equal(target.searchParams.get('fromdate'), '1704067200');
    assert.equal(target.searchParams.get('todate'), '1735689600');
  }
  assert.equal(h.requests(), 0);
});

test('SDK rejects invalid minimum scores and ambiguous dates without source traffic', async t => {
  let apiRequests = 0;
  const h = await connect(undefined, undefined, (async () => { apiRequests++; throw new Error('Invalid filters reached API transport.'); }) as typeof fetch);
  t.after(() => h.close());
  for (const arguments_ of [
    { sort: 'votes', minScore: 1.5 }, { sort: 'votes', minScore: 1_000_000_001 },
    { sort: 'votes', minScore: -1_000_000_001 }, { minScore: 100 }, { sort: 'creation', minScore: 100 },
    { fromDate: '2025-02-30' }, { toDate: '2025-01-01T02:00:00' }, { fromDate: '1960-01-01' },
    { fromDate: '2025-01-02', toDate: '2025-01-01' },
  ]) {
    const response = await h.sdk.callTool({ name: 'api_search', arguments: arguments_ });
    assert.equal(response.isError, true, JSON.stringify(arguments_));
  }
  assert.equal(apiRequests, 0);
  assert.equal(h.requests(), 0);
});
