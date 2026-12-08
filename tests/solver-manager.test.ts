import test from 'node:test';
import assert from 'node:assert/strict';
import { SolverManager } from '../src/solver-manager.js';
import { createConfig } from '../src/config.js';

test('helper preparation is lazy, reuses a pinned ready endpoint, and never owns it', async () => {
  let requests = 0;
  const fetchImpl = (async () => { requests++; return Response.json({ msg: 'FlareSolverr is ready!', version: '3.5.2' }); }) as typeof fetch;
  const manager = new SolverManager(createConfig({ STACKOVERFLOW_SOLVER_AUTO_START: 'false' }), fetchImpl);
  assert.equal(requests, 0); assert.equal(manager.status().ready, false);
  const result = await manager.prepareAccess();
  assert.equal(requests, 1); assert.equal(result.reused, true); assert.equal(result.ownedProcess, false);
  await manager.close(); await assert.rejects(manager.prepareAccess(), { code: 'TRANSPORT_CLOSED' });
});

test('unsupported helper versions are explicit and never replaced', async () => {
  const manager = new SolverManager(createConfig({ STACKOVERFLOW_SOLVER_AUTO_START: 'false' }), (async () => Response.json({ msg: 'FlareSolverr is ready!', version: '2.0' })) as typeof fetch);
  await assert.rejects(manager.prepareAccess(), { code: 'SOLVER_VERSION_MISMATCH' }); await manager.close();
});

test('unavailable external helper and pre-cancelled preparation remain typed', async () => {
  const manager = new SolverManager(createConfig({ STACKOVERFLOW_SOLVER_AUTO_START: 'false' }), (async () => { throw new Error('private paths and token'); }) as typeof fetch);
  await assert.rejects(manager.prepareAccess(), { code: 'SOLVER_UNAVAILABLE' });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(manager.prepareAccess(controller.signal), { code: 'CANCELLED' }); await manager.close();
});

test('cancelling the last preparation subscriber aborts the underlying readiness read', async () => {
  let sourceAborted = false;
  const manager = new SolverManager(createConfig({ STACKOVERFLOW_SOLVER_AUTO_START: 'false' }), (async (_url: any, init: any) => new Promise((_resolve, reject) => { init.signal.addEventListener('abort', () => { sourceAborted = true; reject(init.signal.reason); }, { once: true }); })) as typeof fetch);
  const controller = new AbortController();
  const result = manager.prepareAccess(controller.signal); controller.abort();
  await assert.rejects(result, { code: 'CANCELLED' });
  await manager.close(); assert.equal(sourceAborted, true);
});

test('one cancelled subscriber does not cancel a shared preparation for another', async () => {
  let release!: (value: Response) => void; let sourceAborted = false;
  const manager = new SolverManager(createConfig({ STACKOVERFLOW_SOLVER_AUTO_START: 'false' }), (async (_url: any, init: any) => new Promise<Response>((resolve, reject) => { release = resolve; init.signal.addEventListener('abort', () => { sourceAborted = true; reject(init.signal.reason); }, { once: true }); })) as typeof fetch);
  const controller = new AbortController(); const first = manager.prepareAccess(controller.signal); const second = manager.prepareAccess();
  controller.abort(); await assert.rejects(first, { code: 'CANCELLED' }); assert.equal(sourceAborted, false);
  release(Response.json({ msg: 'FlareSolverr is ready!', version: '3.5.2' }));
  assert.equal((await second).reused, true); await manager.close();
});
