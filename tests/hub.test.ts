import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Mirrors the public schema-1 checks in catalog.rs and setup.rs at hub revision
// 6d0af3bd727baf08985c11c20369bb96219b936b, which admits this source. These
// checks are offline source-contract tests, not a full hub lifecycle rerun.
const readJson = (name: string): any => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));
const manifest = readJson('xim3k-hub.json');
const setup = readJson('xim3k-hub.setup.json');
const control = /[\u0000-\u001f\u007f-\u009f]/u;
const bytes = (value: string) => Buffer.byteLength(value, 'utf8');
const allowedEnv = (key: string) => key.startsWith('STACKOVERFLOW_') && bytes(key) <= 128 && /^[A-Z0-9_]+$/.test(key);
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && bytes(value) <= max && !control.test(value);

function object(value: any, keys: string[], required = keys): void {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  assert.ok(Object.keys(value).every(key => keys.includes(key)), 'Unknown schema property');
  assert.ok(required.every(key => Object.hasOwn(value, key)), 'Missing schema property');
}

function validateManifest(value: any): void {
  object(value, ['schemaVersion', 'id', 'name', 'category', 'runtime', 'install', 'launch', 'health']);
  assert.equal(value.schemaVersion, 1);
  assert.equal(value.id, 'stackoverflow');
  assert.equal(typeof value.name, 'string');
  assert.equal(value.category, 'hacking-mcp');
  object(value.runtime, ['kind', 'minimumMajor']);
  assert.equal(value.runtime.kind, 'node');
  assert.ok(Number.isInteger(value.runtime.minimumMajor) && value.runtime.minimumMajor >= 22 && value.runtime.minimumMajor <= 100);
  object(value.install, ['packageManager', 'packageManagerVersion', 'buildScript', 'frozenLockfile'], ['packageManager', 'buildScript', 'frozenLockfile']);
  assert.ok(['npm', 'pnpm'].includes(value.install.packageManager));
  assert.equal(value.install.buildScript, 'build');
  assert.equal(value.install.frozenLockfile, true);
  if (value.install.packageManagerVersion != null) assert.equal(typeof value.install.packageManagerVersion, 'string');
  if (value.install.packageManager === 'pnpm') assert.match(value.install.packageManagerVersion ?? '', /^[0-9]+\.[0-9]+\.[0-9]+$/);
  object(value.launch, ['entrypoint', 'args', 'env'], ['entrypoint']);
  const entrypoint = value.launch.entrypoint;
  assert.equal(typeof entrypoint, 'string');
  assert.ok(entrypoint.startsWith('dist/') && entrypoint.endsWith('.js'));
  assert.ok(!/[\\:]/.test(entrypoint) && !control.test(entrypoint));
  assert.ok(entrypoint.split('/').every((part: string) => part !== '' && part !== '.' && part !== '..'));
  const args = value.launch.args ?? [];
  assert.ok(Array.isArray(args) && args.length <= 20);
  assert.ok(args.every((arg: any) => typeof arg === 'string' && bytes(arg) <= 1000 && !control.test(arg)));
  const env = value.launch.env ?? {};
  object(env, Object.keys(env), []);
  for (const [key, val] of Object.entries(env)) {
    assert.ok(allowedEnv(key));
    assert.ok(typeof val === 'string' && bytes(val) <= 16384 && !val.includes('\0'));
  }
  object(value.health, ['minimumTools']);
  assert.ok(Number.isInteger(value.health.minimumTools) && value.health.minimumTools >= 1 && value.health.minimumTools <= 10000);
}

function validateSetup(value: any): void {
  object(value, ['schemaVersion', 'title', 'description', 'fields', 'profiles']);
  assert.equal(value.schemaVersion, 1);
  assert.ok(text(value.title, 120) && text(value.description, 2000));
  assert.ok(Array.isArray(value.fields) && value.fields.length <= 30);
  assert.ok(Array.isArray(value.profiles) && value.profiles.length >= 1 && value.profiles.length <= 8);
  const fields = new Map<string, any>();
  for (const field of value.fields) {
    object(field, ['key', 'label', 'description', 'secret', 'placeholder', 'options'], ['key', 'label', 'description', 'secret', 'placeholder']);
    assert.ok(typeof field.key === 'string' && allowedEnv(field.key) && !fields.has(field.key));
    assert.ok(text(field.label, 120) && text(field.description, 1000));
    assert.equal(typeof field.secret, 'boolean');
    assert.ok(typeof field.placeholder === 'string' && bytes(field.placeholder) <= 160 && !control.test(field.placeholder));
    const options = field.options ?? [];
    assert.ok(Array.isArray(options) && options.length <= 20 && !(field.secret && options.length));
    const seen = new Set();
    for (const option of options) {
      object(option, ['value', 'label']);
      assert.ok(text(option.value, 160) && text(option.label, 120) && !seen.has(option.value));
      seen.add(option.value);
    }
    fields.set(field.key, field);
  }
  const ids = new Set();
  for (const profile of value.profiles) {
    object(profile, ['id', 'label', 'description', 'values', 'clear', 'fields', 'required'], ['id', 'label', 'description', 'values', 'fields']);
    assert.ok(text(profile.id, 64) && /^[a-z0-9-]+$/.test(profile.id) && !ids.has(profile.id));
    ids.add(profile.id);
    assert.ok(text(profile.label, 120) && text(profile.description, 1000));
    object(profile.values, Object.keys(profile.values), []);
    assert.ok(Object.keys(profile.values).length <= 30);
    const clear = profile.clear ?? [];
    const required = profile.required ?? [];
    for (const keys of [clear, required, profile.fields]) {
      assert.ok(Array.isArray(keys) && keys.length <= 30 && keys.every((key: any) => typeof key === 'string' && fields.has(key)));
    }
    assert.equal(new Set(profile.fields).size, profile.fields.length);
    assert.ok(required.every((key: string) => profile.fields.includes(key)));
    assert.ok(clear.every((key: string) => !profile.fields.includes(key) && !Object.hasOwn(profile.values, key)));
    for (const [key, val] of Object.entries(profile.values)) {
      const field = fields.get(key);
      assert.ok(field && !field.secret && !['TOKEN', 'SECRET', 'PASSWORD', 'API_KEY'].some(part => key.includes(part)));
      assert.ok(text(val, 1000));
      assert.ok(!(field.options?.length) || field.options.some((option: any) => option.value === val));
    }
  }
}

test('hub manifest matches schema, entrypoint, runtime, frozen installation, and discovery contract', () => {
  validateManifest(manifest);
  assert.deepEqual(manifest.launch.args, []);
  assert.equal(manifest.launch.entrypoint, 'dist/server.js');
  assert.equal(manifest.health.minimumTools, 10);
  assert.ok(bytes(JSON.stringify(manifest)) <= 128 * 1024);
  const pkg = readJson('package.json');
  const lock = readJson('package-lock.json');
  assert.ok(text(pkg.version, 99));
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(typeof pkg.scripts.build, 'string');
  assert.equal(pkg.engines.node, '>=22');
});

test('source matches the admitted hub launch defaults and preinstallation settings', () => {
  // The reviewed hub catalog's explicit Stack Overflow fallback launch recipe.
  assert.deepEqual(manifest.launch.env, {
    STACKOVERFLOW_TRANSPORT: 'auto',
    STACKOVERFLOW_TIMEOUT_MS: '20000',
    STACKOVERFLOW_OPERATION_TIMEOUT_MS: '120000',
  });
  assert.equal(readJson('package.json').repository.url, 'git+https://github.com/Ximeeek/stackoverflow-mcp.git');
  const reviewedHubFields = new Map([
    ['STACKOVERFLOW_TRANSPORT', 'auto'],
    ['STACKOVERFLOW_SOLVER_AUTO_START', 'true'],
    ['STACKOVERFLOW_SOLVER_URL', 'http://127.0.0.1:8191/v1'],
    ['STACKOVERFLOW_TIMEOUT_MS', '20000'],
    ['STACKOVERFLOW_OPERATION_TIMEOUT_MS', '120000'],
  ]);
  for (const [key, placeholder] of reviewedHubFields) {
    const field = setup.fields.find((entry: any) => entry.key === key);
    assert.ok(field, `The admitted hub setting ${key} must remain configurable`);
    assert.equal(field.placeholder, placeholder);
    assert.equal(field.secret, false);
  }
  assert.deepEqual(setup.fields.find((entry: any) => entry.key === 'STACKOVERFLOW_TRANSPORT').options.map((option: any) => option.value), ['auto', 'http', 'solver']);
  assert.deepEqual(setup.fields.find((entry: any) => entry.key === 'STACKOVERFLOW_SOLVER_AUTO_START').options.map((option: any) => option.value), ['true', 'false']);
});

test('manifest rejects unsafe launch paths, unknown fields, identity changes, and environment escapes', () => {
  const changes: Array<(value: any) => void> = [
    v => { v.unrecognized = true; },
    v => { v.runtime.command = 'node'; },
    v => { v.install.command = 'npm ci'; },
    v => { v.launch.transport = 'http'; },
    v => { v.health.extra = true; },
    v => { v.id = 'reddit'; },
    v => { v.schemaVersion = 2; },
    v => { v.category = 'research'; },
    v => { v.runtime.kind = 'python'; },
    v => { v.runtime.minimumMajor = 21; },
    v => { v.runtime.minimumMajor = 22.5; },
    v => { v.install.frozenLockfile = false; },
    v => { v.install.packageManager = 'pnpm'; },
    v => { v.launch.env.NODE_OPTIONS = '--require=untrusted'; },
    v => { v.launch.env.STACKOVERFLOW_TOKEN = 'bad\0value'; },
    v => { v.launch.args = ['line\nbreak']; },
    v => { v.health.minimumTools = 0; }
  ];
  for (const path of ['/dist/server.js', 'dist/../server.js', 'dist//server.js', 'dist/./server.js', 'dist\\server.js', 'C:/dist/server.js', 'src/server.ts']) changes.push(v => { v.launch.entrypoint = path; });
  for (const change of changes) {
    const value = structuredClone(manifest);
    change(value);
    assert.throws(() => validateManifest(value));
  }
});

test('guided setup is credential-free with autonomous, local-helper, and HTTP profiles', () => {
  validateSetup(setup);
  assert.ok(bytes(JSON.stringify(setup)) <= 64 * 1024);
  assert.equal(setup.profiles[0].id, 'autonomous');
  assert.deepEqual(setup.profiles[0].required, []);
  assert.equal(setup.profiles[0].values.STACKOVERFLOW_TRANSPORT, 'auto');
  assert.equal(setup.profiles[0].values.STACKOVERFLOW_SOLVER_AUTO_START, 'true');
  assert.ok(setup.fields.every((field: any) => !field.secret));
  const helper = setup.profiles.find((profile: any) => profile.id === 'external-local-helper');
  assert.deepEqual(helper.required, ['STACKOVERFLOW_SOLVER_URL']);
  const http = setup.profiles.find((profile: any) => profile.id === 'http-only');
  assert.equal(http.values.STACKOVERFLOW_TRANSPORT, 'http');
  assert.deepEqual(http.clear, ['STACKOVERFLOW_SOLVER_URL']);
});

test('guided setup rejects unknown properties, loader keys, invalid requirements, and public secrets', () => {
  const changes: Array<(value: any) => void> = [
    v => { v.extra = true; },
    v => { v.fields[0].defaultValue = 'auto'; },
    v => { v.profiles[0].command = 'node'; },
    v => { v.fields[0].key = 'NODE_OPTIONS'; },
    v => { v.fields[0].secret = true; },
    v => { v.profiles[0].required = ['STACKOVERFLOW_SOLVER_URL']; },
    v => { v.profiles[0].clear = ['STACKOVERFLOW_TRANSPORT']; },
    v => { v.profiles[0].fields = ['STACKOVERFLOW_TIMEOUT_MS', 'STACKOVERFLOW_TIMEOUT_MS']; },
    v => { v.profiles[0].values.STACKOVERFLOW_TRANSPORT = 'unknown-mode'; },
    v => { v.profiles.push(structuredClone(v.profiles[0])); },
    v => { v.title = 'bad\ntitle'; },
    v => {
      v.fields.push({ key: 'STACKOVERFLOW_API_KEY', label: 'Key', description: 'Synthetic test key.', secret: false, placeholder: '' });
      v.profiles[0].values.STACKOVERFLOW_API_KEY = 'synthetic-test-value';
    }
  ];
  for (const change of changes) {
    const value = structuredClone(setup);
    change(value);
    assert.throws(() => validateSetup(value));
  }
});
