import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const installer = fileURLToPath(new URL('../scripts/start-html-solver.ps1', import.meta.url));
const harness = fileURLToPath(new URL('./fixtures/installer-harness.ps1', import.meta.url));

async function scenario(name: string, previous: boolean, assertion: (state: {
  root: string; install: string; result: any; beforeMarker: string;
}) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'stackoverflow-installer-test-'));
  const install = path.join(root, 'runtime');
  const archive = path.join(root, 'fixture.zip');
  const beforeMarker = '{"version":"previous","archiveSha256":"old"}';
  try {
    await mkdir(install);
    await writeFile(archive, 'intentionally not a release archive');
    if (previous) {
      await mkdir(path.join(install, 'flaresolverr'));
      await writeFile(path.join(install, 'flaresolverr', 'flaresolverr.exe'), 'old runtime');
      await writeFile(path.join(install, 'installed.json'), beforeMarker);
    }
    const { stdout, stderr } = await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive',
      '-ExecutionPolicy', 'Bypass', '-File', harness, '-Installer', installer, '-InstallDirectory', install,
      '-ArchivePath', archive, '-Scenario', name], { windowsHide: true, timeout: 15000, maxBuffer: 32768 });
    assert.equal(stderr, '');
    await assertion({ root, install, result: JSON.parse(stdout.trim()), beforeMarker });
  } finally {
    // root is the absolute path returned by mkdtemp, never an external runtime.
    await rm(root, { recursive: true, force: true });
  }
}

test('Windows installer rejects corrupt archives without publishing runtime state', { skip: process.platform !== 'win32' }, async () => {
  await scenario('corrupt-archive', false, async ({ install, result }) => {
    assert.equal(result.ok, false);
    assert.match(result.message, /SHA-256/);
    assert.deepEqual(await readdir(install), ['install.lock']);
  });
});

test('interrupted helper download removes its partial archive and releases the lock', { skip: process.platform !== 'win32' }, async () => {
  await scenario('download-interrupted', false, async ({ install, result }) => {
    assert.equal(result.ok, false);
    assert.match(result.message, /interrupted download/);
    assert.deepEqual(await readdir(install), ['install.lock']);
    await rm(path.join(install, 'install.lock'));
  });
});

test('a corrupt downloaded helper archive is rejected and its partial file removed', { skip: process.platform !== 'win32' }, async () => {
  await scenario('download-corrupt', false, async ({ install, result }) => {
    assert.equal(result.ok, false);
    assert.match(result.message, /SHA-256/);
    assert.deepEqual(await readdir(install), ['install.lock']);
  });
});

test('installer enforces the lock budget without changing an existing runtime', { skip: process.platform !== 'win32' }, async () => {
  await scenario('locked', true, async ({ install, result, beforeMarker }) => {
    assert.equal(result.ok, false);
    assert.match(result.message, /release its lock/);
    assert.equal(await readFile(path.join(install, 'flaresolverr', 'flaresolverr.exe'), 'utf8'), 'old runtime');
    assert.equal(await readFile(path.join(install, 'installed.json'), 'utf8'), beforeMarker);
  });
});

test('installer rolls back runtime and marker faults without losing its previous executable', { skip: process.platform !== 'win32' }, async t => {
  for (const name of ['extraction-failed', 'missing-executable', 'backup-failed', 'publish-failed', 'marker-write-failed', 'marker-move-failed', 'marker-replace-partial-failed']) {
    await t.test(name, async () => scenario(name, true, async ({ install, result, beforeMarker }) => {
      assert.equal(result.ok, false, name);
      assert.match(result.message, name === 'missing-executable' ? /expected executable/ : /Injected/, name);
      assert.equal(await readFile(path.join(install, 'flaresolverr', 'flaresolverr.exe'), 'utf8'), 'old runtime', name);
      assert.equal(await readFile(path.join(install, 'installed.json'), 'utf8'), beforeMarker, name);
      assert.deepEqual((await readdir(install)).sort(), ['flaresolverr', 'install.lock', 'installed.json']);
    }));
  }
});

test('a failed rollback retains the previous runtime backup and never publishes success', { skip: process.platform !== 'win32' }, async () => {
  await scenario('rollback-failed', true, async ({ install, result, beforeMarker }) => {
    assert.equal(result.ok, false);
    assert.match(result.message, /rollback move failure/);
    assert.equal(await readFile(path.join(install, 'installed.json'), 'utf8'), beforeMarker);
    const entries = await readdir(install);
    const backup = entries.find(name => name.startsWith('.previous-'));
    assert.ok(backup);
    assert.equal(await readFile(path.join(install, backup, 'flaresolverr.exe'), 'utf8'), 'old runtime');
    assert.equal(entries.includes('flaresolverr'), false);
    assert.equal(entries.some(name => name.startsWith('.extract-') || name.startsWith('.installed-')), false);
  });
});

test('a failed first install removes the unpublished runtime', { skip: process.platform !== 'win32' }, async () => {
  await scenario('marker-write-failed', false, async ({ install, result }) => {
    assert.equal(result.ok, false);
    assert.deepEqual(await readdir(install), ['install.lock']);
  });
});

test('installer commits a verified staged runtime and marker together', { skip: process.platform !== 'win32' }, async () => {
  await scenario('success', true, async ({ install, result }) => {
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal((await readFile(path.join(install, 'flaresolverr', 'flaresolverr.exe'), 'utf8')).trim(), 'new runtime');
    const marker = JSON.parse((await readFile(path.join(install, 'installed.json'), 'utf8')).replace(/^\uFEFF/, ''));
    assert.equal(marker.version, '3.5.2');
    assert.equal(marker.archiveSha256, '309ABD7C821546325AE6C509B40D969C5E39034BE2314D21B3F5E0517FEDA7A7');
    assert.deepEqual((await readdir(install)).sort(), ['flaresolverr', 'install.lock', 'installed.json']);
  });
});
