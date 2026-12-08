import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfig } from '../src/config.js';
import { safeURL, validateSolverURL } from '../src/urls.js';

test('configuration validates bounds and retains unattended defaults', () => {
  const config = createConfig({});
  assert.equal(config.transport, 'auto'); assert.equal(config.solverURL, 'http://127.0.0.1:8191/v1');
  assert.equal(config.operationTimeoutMs, 120000); assert.ok(config.maxCacheBytes <= 16 * 1024 * 1024);
  for (const env of [{ STACKOVERFLOW_TRANSPORT: 'browser' }, { STACKOVERFLOW_OPERATION_TIMEOUT_MS: '300001' }, { STACKOVERFLOW_CACHE_TTL_MS: 'NaN' }, { STACKOVERFLOW_SOLVER_AUTO_START: 'yes' }, { STACKOVERFLOW_USER_AGENT: 'hello\nsecret' }, { STACKOVERFLOW_MAX_CACHE_BYTES: '999999999' }]) assert.throws(() => createConfig(env), { code: 'INVALID_CONFIG' });
});

test('all native read routes and their continuations are accepted', () => {
  const urls = [
    '/search?q=%5Bpython%5D+list&page=2&tab=Relevance&pagesize=15&searchOn=3',
    '/questions?tab=Newest&page=2', '/questions/tagged/c%2b%2b?sort=newest', '/questions/42/a-title?answertab=score&pagesize=5', '/a/43', '/q/42',
    '/posts/42/comments?includeDeleted=false', '/questions/linked/42', '/posts/42/revisions', '/posts/42/timeline', '/revisions/c05edb0d-195a-4c66-9bb2-b60372f07489/view-source',
    '/tags?tab=popular&filter=python', '/tags/c%2b%2b/info', '/tags/python/synonyms', '/users/22656?tab=profile', '/users/jon-skeet', '/users/22656/jon-skeet?tab=answers&sort=votes&page=2',
    '/feeds', '/feeds/tag/python', '/feeds/question/42',
  ];
  for (const input of urls) assert.ok(safeURL(input).startsWith('https://stackoverflow.com/'), input);
  assert.equal(safeURL('http://www.stackoverflow.com/q/42#43'), 'https://stackoverflow.com/q/42');
});

test('external origins, actions, credentials and unsupported parameters are rejected', () => {
  for (const input of ['https://stackoverflow.com.evil.invalid/questions/42', 'https://127.0.0.1/questions/42', 'file:///etc/passwd', 'https://user:pass@stackoverflow.com/questions/42', '//example.com/questions/42', '/posts/42/vote/2', '/questions/42/edit', '/users/login', '/users/logout', '/search?redirect=https://example.com', '/questions/42%2fedit', '/questions/42\\edit', '/questions/42/%zz']) assert.throws(() => safeURL(input), { code: 'INVALID_URL' }, input);
});

test('solver URLs are strict loopback ports without credentials or arbitrary paths', () => {
  assert.equal(validateSolverURL('http://127.0.0.1:8191'), 'http://127.0.0.1:8191/v1');
  assert.equal(validateSolverURL('http://[::1]:8191/v1'), 'http://[::1]:8191/v1');
  for (const url of ['https://127.0.0.1:8191', 'http://localhost:8191', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://user@127.0.0.1:8191', 'http://example.com:8191', 'http://127.0.0.1:8191/admin']) assert.throws(() => validateSolverURL(url), { code: 'INVALID_CONFIG' });
});
