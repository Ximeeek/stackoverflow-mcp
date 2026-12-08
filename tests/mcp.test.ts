import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createConfig } from '../src/config.js';
import { HtmlTransport } from '../src/transport.js';
import { StackOverflowClient } from '../src/service.js';
import { createServer } from '../src/server.js';

async function connect(responseHtml = '<html><main>Unexpected source shape</main></html>') {
  let requests = 0;
  const config = createConfig({ STACKOVERFLOW_TRANSPORT: 'http', STACKOVERFLOW_SOLVER_AUTO_START: 'false', STACKOVERFLOW_REQUEST_INTERVAL_MS: '0' });
  const html = new HtmlTransport(config, {
    fetch: (async () => { requests++; return new Response(responseHtml, { headers: { 'content-type': 'text/html' } }); }) as typeof fetch,
    manager: { prepareAccess: async () => { throw new Error('An offline MCP call attempted helper startup'); }, status: () => ({ ready: false }), close: async () => {} }
  });
  const service = new StackOverflowClient(config, html);
  const { server } = createServer(service);
  const sdk = new Client({ name: 'stackoverflow-integration-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await sdk.connect(clientTransport);
  return { sdk, service, requests: () => requests, close: async () => { await sdk.close(); await server.close(); await service.close(); } };
}

const value = (result: any) => result.structuredContent ?? JSON.parse(result.content.find((item: any) => item.type === 'text').text);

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
  assert.equal(value(status).hub.catalogAdmissionRequired, true);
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
