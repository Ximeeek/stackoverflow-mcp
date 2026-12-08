import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

const manifest = JSON.parse(await readFile(new URL('../xim3k-hub.json', import.meta.url), 'utf8'));
const entrypoint = fileURLToPath(new URL(`../${manifest.launch.entrypoint}`, import.meta.url));
const cwd = await mkdtemp(join(tmpdir(), 'stackoverflow-mcp-health-'));
const guard = join(cwd, 'offline-guard.cjs');
await writeFile(guard, `
const fs = require('node:fs');
const path = require('node:path');
function denied() {
  fs.appendFileSync(path.join(process.cwd(), '.forbidden-side-effect'), 'attempt\\n');
  throw new Error('Network and child processes are forbidden during offline discovery.');
}
globalThis.fetch = denied;
for (const moduleName of ['node:http', 'node:https']) {
  const mod = require(moduleName);
  mod.request = denied;
  mod.get = denied;
}
require('node:net').Socket.prototype.connect = denied;
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  require('node:child_process')[name] = denied;
}
require('node:module').syncBuiltinESMExports();
`);
const baseline = (await readdir(cwd)).sort();
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith('STACKOVERFLOW_') || key === 'NODE_OPTIONS') delete env[key];
Object.assign(env, manifest.launch.env, {
  STACKOVERFLOW_TRANSPORT: 'auto',
  STACKOVERFLOW_SOLVER_URL: 'http://127.0.0.1:1/v1',
  STACKOVERFLOW_SOLVER_AUTO_START: 'true'
});

const child = spawn(process.execPath, ['--require', guard, entrypoint, ...(manifest.launch.args ?? [])], {
  cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
});
const pending = new Map();
const deadline = Date.now() + 45000;
let buffer = '';
let bytesRead = 0;
let protocolError;
let exitError;
let sequence = 0;
const decoder = new StringDecoder('utf8');
const closed = new Promise(resolve => child.once('close', resolve));

function fail(error) {
  protocolError ??= error;
  for (const waiter of pending.values()) {
    clearTimeout(waiter.timer);
    waiter.reject(error);
  }
  pending.clear();
}

child.on('error', error => {
  exitError = error;
  fail(new Error('The MCP process could not start. Build the declared entrypoint first.'));
});
// Consume stderr without publishing private paths, tokens, or raw upstream errors.
child.stderr.on('data', () => {});
child.stdout.on('data', chunk => {
  bytesRead += chunk.length;
  if (bytesRead > 8 * 1024 * 1024) return fail(new Error('Discovery exceeded the hub stdout budget.'));
  buffer += decoder.write(chunk);
  while (buffer.includes('\n')) {
    const end = buffer.indexOf('\n');
    const line = buffer.slice(0, end).trim();
    buffer = buffer.slice(end + 1);
    if (!line) continue;
    if (Buffer.byteLength(line) > 2 * 1024 * 1024) return fail(new Error('A protocol line exceeded the hub limit.'));
    let value;
    try { value = JSON.parse(line); }
    catch { return fail(new Error('The MCP wrote non-JSON text to stdout.')); }
    if (value?.jsonrpc !== '2.0') return fail(new Error('The MCP wrote an invalid JSON-RPC envelope.'));
    const waiter = pending.get(value.id);
    if (waiter) {
      clearTimeout(waiter.timer);
      pending.delete(value.id);
      if (value.error) waiter.reject(new Error('The MCP rejected an offline health request.'));
      else waiter.resolve(value.result);
    }
  }
  if (Buffer.byteLength(buffer) > 2 * 1024 * 1024) fail(new Error('An unterminated protocol line exceeded the hub limit.'));
});
child.once('close', code => {
  if (pending.size) fail(new Error(`The MCP closed before discovery completed (exit ${code ?? 'signal'}).`));
});

function request(method, params) {
  if (protocolError) return Promise.reject(protocolError);
  if (exitError || child.exitCode !== null || child.signalCode !== null) return Promise.reject(new Error('The MCP process is not running.'));
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.reject(new Error('The hub discovery deadline expired.'));
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Offline health request timed out: ${method}`));
    }, remaining);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n', error => {
      if (error) fail(new Error('The MCP closed its protocol input.'));
    });
  });
}

try {
  const initialized = await request('initialize', {
    protocolVersion: '2024-11-05', capabilities: {},
    clientInfo: { name: 'xim3k-hub-health', version: '1.0.0' }
  });
  assert.equal(typeof initialized.protocolVersion, 'string');
  assert.ok(initialized.capabilities && typeof initialized.capabilities === 'object');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const seen = new Set();
  let cursor;
  for (let page = 0; page < 50; page++) {
    const listed = await request('tools/list', cursor ? { cursor } : {});
    assert.ok(Array.isArray(listed.tools));
    for (const tool of listed.tools) {
      assert.equal(typeof tool.name, 'string');
      assert.ok(tool.name.length && !seen.has(tool.name), 'Tool names must be nonempty and unique');
      seen.add(tool.name);
    }
    assert.ok(seen.size <= 10000);
    cursor = listed.nextCursor;
    if (cursor === undefined) break;
    assert.equal(typeof cursor, 'string');
    assert.notEqual(page, 49, 'The MCP exceeded 50 discovery pages');
  }
  assert.ok(seen.size >= Math.max(10, manifest.health.minimumTools));
  assert.ok(seen.has('source_status'));
  const status = await request('tools/call', { name: 'source_status', arguments: {} });
  assert.notEqual(status.isError, true, 'The local status tool must work without source access');
  assert.ok(Array.isArray(status.content));
  assert.ifError(protocolError);
  assert.deepEqual((await readdir(cwd)).sort(), baseline, 'Discovery/status must not write state or attempt network/helper startup');
  console.log(`PASS raw 2024-11-05 handshake, ${seen.size} unique tools, local status, offline startup, clean independent cwd`);
} finally {
  for (const waiter of pending.values()) clearTimeout(waiter.timer);
  pending.clear();
  child.stdin.end();
  if (child.exitCode === null && child.signalCode === null) child.kill();
  await Promise.race([closed, new Promise(resolve => {
    const timer = setTimeout(resolve, 5000);
    timer.unref();
  })]);
  await rm(cwd, { recursive: true, force: true });
}
