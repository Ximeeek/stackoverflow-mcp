#!/usr/bin/env node
/** Bounded, read-only live checks for the audit's high-impact reproducers. */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const output = process.argv.find(argument => argument.startsWith('--output='))?.slice(9) ?? 'docs/audit-live-reproducers.json';
const transport = new StdioClientTransport({ command: process.execPath,
  args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))], stderr: 'pipe', env: { ...process.env } });
const client = new Client({ name: 'stackoverflow-audit-reproducers', version: '1.0.0' });
const report = { startedAt: new Date().toISOString(), node: process.version, platform: process.platform, protocol: 'stdio', results: [] };
let failures = 0;
async function check(id, name, args, verify) {
  const started = Date.now();
  try {
    const result = await client.callTool({ name, arguments: args }, undefined,
      { timeout: Number(process.env.STACKOVERFLOW_OPERATION_TIMEOUT_MS ?? 120000) + 15000 });
    const data = result.structuredContent ?? JSON.parse(result.content.find(item => item.type === 'text').text);
    if (result.isError) throw Object.assign(new Error(data.message), { code: data.code });
    const observed = verify(data);
    report.results.push({ id, tool: name, args, passed: true, durationMs: Date.now() - started,
      source: data.source ?? null, observed });
    console.log(`PASS ${id} ${name}`);
    return data;
  } catch (error) {
    failures++;
    report.results.push({ id, tool: name, args, passed: false, durationMs: Date.now() - started,
      error: { code: error.code ?? 'ASSERTION_FAILED', message: error.code ? error.message : 'Live regression assertion failed.' } });
    console.log(`FAIL ${id} ${name}`);
    return null;
  } finally { await writeFile(output, JSON.stringify(report, null, 2) + '\n'); }
}
try {
  await client.connect(transport);
  const tools = await client.listTools();
  assert.equal(tools.tools.length, 27);
  report.server = client.getServerVersion();
  await check('SO-01', 'get_related_questions', { questionId: 20082221, maxItems: 50, fresh: true }, data => {
    assert.ok(data.items.length > 0, 'A nonempty live sidebar is needed for this reproducer.');
    assert.equal(new Set(data.items.map(item => item.id)).size, data.items.length);
    assert.ok(data.items.every(item => item.title && !/^-?[\d,.]+$/.test(item.title)));
    return { items: data.items.map(item => ({ id: item.id, title: item.title })), coverage: data.coverage };
  });
  for (const sort of ['name', 'popular']) await check(`SO-02-${sort}`, 'list_tags', { query: 'async', sort, maxItems: 50, fresh: true }, data => {
    assert.equal(data.method, 'official_api_tag_filter');
    assert.ok(data.items.length > 0);
    assert.ok(data.items.every(item => item.name.toLowerCase().includes('async')));
    assert.equal(new URL(data.source.requestedUrl).searchParams.get('inname'), 'async');
    return { names: data.items.map(item => item.name), pagination: data.pagination, method: data.method };
  });
  await check('SO-02-empty', 'list_tags', { query: 'xim3k-no-such-tag-6049138', sort: 'name', fresh: true }, data => {
    assert.deepEqual(data.items, []);
    assert.equal(data.pagination.nextPage, null);
    return { count: data.items.length, method: data.method };
  });
  await check('SO-03', 'get_tag_synonyms', { tag: 'c#', maxItems: 50, fresh: true }, data => {
    const approved = data.items.filter(item => item.status === 'approved');
    for (const name of ['c-sharp', 'c#.net', 'c#-language', 'visual-c#', 'csharp', '.cs-file']) {
      assert.ok(approved.some(item => item.from === name && item.to === 'c#'), name);
    }
    assert.equal(data.emptyConfirmed, false);
    return { approved, emptyConfirmed: data.emptyConfirmed };
  });
  const first = await check('SO-05-first', 'get_feed', { kind: 'question', questionId: 20082221, maxItems: 2, maxContentChars: 500 }, data => {
    assert.ok(data.items[1].contentCoverage.nextOffset > 0);
    return { coverage: data.items.map(item => ({ id: item.id, ...item.contentCoverage })) };
  });
  if (first) await check('SO-05-continued', 'get_feed', { kind: 'question', questionId: 20082221, maxItems: 2,
    maxContentChars: 500, contentOffset: first.items[1].contentCoverage.nextOffset }, data => {
    assert.equal(data.source.snapshotId, first.source.snapshotId);
    assert.equal(data.items[1].contentCoverage.offset, first.items[1].contentCoverage.nextOffset);
    assert.notEqual(data.items[1].content, first.items[1].content);
    return { coverage: data.items.map(item => ({ id: item.id, ...item.contentCoverage })) };
  });
  await check('SO-06', 'api_search', { query: 'async', sort: 'votes', minScore: 100, maxItems: 3 }, data => {
    assert.equal(new URL(data.source.requestedUrl).searchParams.get('min'), '100');
    assert.ok(data.items.length > 0 && data.items.every(item => item.score >= 100));
    return { scores: data.items.map(item => item.score), method: data.method };
  });
  await check('SO-07', 'get_post_timeline', { postId: 20082221, itemOffset: 8, maxItems: 1, maxContentChars: 100 }, data => {
    assert.equal(data.items.length, 1);
    assert.ok(data.items[0].comment.length <= 100);
    assert.equal(data.items[0].commentCoverage.returnedChars, data.items[0].comment.length);
    return { commentCoverage: data.items[0].commentCoverage };
  });
  await check('SO-09-vanity', 'get_user_posts', { userId: 22656, kind: 'answers', maxItems: 2 }, data => {
    assert.equal(data.userId, 22656);
    assert.ok(data.items.length > 0);
    return { userId: data.userId, ids: data.items.map(item => item.id) };
  });
} finally {
  await client.close();
  report.finishedAt = new Date().toISOString();
  report.failures = failures;
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
}
if (failures) process.exitCode = 1;
