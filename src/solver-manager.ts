import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import type { Config } from './config.js';
import { AppError, abortError } from './errors.js';

const VERSION = '3.5.2';

/** A misbehaving local peer must not hold preparation open past cancellation. */
function untilAborted<T>(task: Promise<T>, signal: AbortSignal, release?: (value: T) => void): Promise<T> {
  if (signal.aborted) { void task.then(value => release?.(value), () => {}); return Promise.reject(abortError(signal)); }
  return new Promise((resolve, reject) => {
    const cancel = () => { cleanup(); reject(abortError(signal)); };
    const cleanup = () => signal.removeEventListener('abort', cancel);
    signal.addEventListener('abort', cancel, { once: true });
    task.then(value => { cleanup(); if (signal.aborted) release?.(value); resolve(value); }, error => { cleanup(); reject(error); });
    if (signal.aborted) cancel();
  });
}

/** Reuse a local helper, or provision a pinned helper lazily on Windows. */
export class SolverManager {
  private owned?: ChildProcess;
  private starting?: Promise<Record<string, unknown>>;
  private startingController?: AbortController;
  private subscribers = new Set<symbol>();
  private closed = false;
  private ready = false;
  private lifetime = new AbortController();

  constructor(private readonly config: Config, private readonly fetchImpl: typeof fetch = fetch) {}

  status() { return { endpoint: this.config.solverURL, version: VERSION, ready: this.ready, autoStart: this.config.solverAutoStart, ownedProcess: !!this.owned && this.owned.exitCode === null, preparing: !!this.starting }; }

  async prepareAccess(signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (this.closed) throw new AppError('TRANSPORT_CLOSED', 'The HTML transport has closed.');
    if (signal?.aborted) throw abortError(signal);
    if (this.startingController?.signal.aborted) throw new AppError('CLIENT_BUSY', 'A cancelled helper preparation is still draining. Retry after it finishes.');
    if (!this.starting) {
      this.startingController = new AbortController();
      this.starting = this.prepare(this.startingController.signal).finally(() => { this.starting = undefined; this.startingController = undefined; });
    }
    const task = this.starting;
    const subscriber = Symbol(); this.subscribers.add(subscriber);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: unknown, value?: Record<string, unknown>) => {
        if (settled) return; settled = true;
        signal?.removeEventListener('abort', cancel); this.subscribers.delete(subscriber);
        if (error) reject(error); else resolve(value!);
      };
      const cancel = () => {
        finish(signal ? abortError(signal) : new AppError('CANCELLED', 'The operation was cancelled.'));
        if (!this.subscribers.size) this.startingController?.abort(new AppError('CANCELLED', 'The helper preparation was cancelled.'));
      };
      signal?.addEventListener('abort', cancel, { once: true });
      task.then(value => finish(undefined, value), error => finish(error));
      if (signal?.aborted) cancel();
    });
  }

  private async probe(signal: AbortSignal): Promise<boolean> {
    const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
    let response: Response;
    try { response = await untilAborted(this.fetchImpl(new URL('/', this.config.solverURL), { redirect: 'error', signal: probeSignal }), probeSignal,
      late => { void late.body?.cancel().catch(() => {}); }); }
    catch { if (signal.aborted) throw abortError(signal); return false; }
    if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') || '')) { void response.body?.cancel().catch(() => {}); throw new AppError('SOLVER_UNAVAILABLE', 'The configured local port is not a supported HTML helper.'); }
    const reader = response.body?.getReader();
    if (!reader) throw new AppError('SOLVER_UNAVAILABLE', 'The local HTML helper returned no readiness document.');
    let body = ''; const decoder = new TextDecoder();
    try {
      for (;;) { const part = await untilAborted(reader.read(), probeSignal); if (part.done) break; body += decoder.decode(part.value, { stream: true }); if (body.length > 4096) throw new AppError('SOLVER_UNAVAILABLE', 'The local helper readiness document is invalid.'); }
      let state: any; try { state = JSON.parse(body); } catch { throw new AppError('SOLVER_UNAVAILABLE', 'The local helper readiness document is invalid.'); }
      if (state?.msg !== 'FlareSolverr is ready!' || state?.version !== VERSION) throw new AppError('SOLVER_VERSION_MISMATCH', 'The local HTML helper must be FlareSolverr 3.5.2.');
      if (signal.aborted) throw abortError(signal);
      return true;
    } catch (error) {
      if (signal.aborted) throw abortError(signal);
      if (error instanceof AppError) throw error;
      throw new AppError('SOLVER_UNAVAILABLE', 'The local HTML helper readiness read failed.');
    } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
  }

  private async prepare(preparationSignal: AbortSignal): Promise<Record<string, unknown>> {
    const signal = AbortSignal.any([this.lifetime.signal, preparationSignal, AbortSignal.timeout(this.config.operationTimeoutMs)]);
    this.ready = false;
    if (await this.probe(signal)) { this.ready = true; return { ...this.status(), reused: true }; }
    this.ready = false;
    if (!this.config.solverAutoStart || process.platform !== 'win32') throw new AppError('SOLVER_UNAVAILABLE', 'Start the local FlareSolverr helper, or enable its Windows automatic startup.');
    const endpoint = new URL(this.config.solverURL);
    if (endpoint.hostname !== '127.0.0.1') throw new AppError('SOLVER_UNAVAILABLE', 'Automatic helper startup requires a 127.0.0.1 endpoint.');
    const executable = await this.provision(signal);
    if (signal.aborted || this.closed) throw abortError(signal);
    // Another MCP process can have prepared the shared endpoint while installing.
    if (await this.probe(signal)) { this.ready = true; return { ...this.status(), reused: true }; }
    // Upstream's Windows driver cache otherwise collides across helper instances.
    // Isolate the owned child's profile; the MCP and personal profile stay untouched.
    const helperProfile = path.join(this.config.dataDir, 'helper-profile', 'port-' + endpoint.port);
    const roaming = path.join(helperProfile, 'AppData', 'Roaming');
    const local = path.join(helperProfile, 'AppData', 'Local');
    await Promise.all([mkdir(roaming, { recursive: true }), mkdir(local, { recursive: true })]);
    if (signal.aborted || this.closed) throw abortError(signal);
    const child = spawn(executable, [], {
      cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore',
      env: { ...process.env, USERPROFILE: helperProfile, APPDATA: roaming, LOCALAPPDATA: local, HOST: '127.0.0.1', PORT: endpoint.port, HEADLESS: 'true', LOG_LEVEL: 'warning', LOG_HTML: 'false' },
    });
    this.owned = child;
    let failed = false;
    child.on('error', () => { failed = true; this.ready = false; });
    child.on('exit', () => { this.ready = false; });
    try {
      const deadline = Date.now() + Math.min(45_000, this.config.operationTimeoutMs);
      while (Date.now() < deadline) {
        if (signal.aborted) throw abortError(signal);
        if (failed || child.exitCode !== null) throw new AppError('SOLVER_START_FAILED', 'The local HTML helper exited before it became ready.');
        if (await this.probe(signal)) { this.ready = true; return { ...this.status(), reused: false }; }
        await delay(400, undefined, { signal });
      }
      throw new AppError('SOLVER_START_TIMEOUT', 'The local HTML helper did not become ready within its startup deadline.');
    } catch (error) { await this.stopOwned(); if (error instanceof AppError) throw error; if (signal.aborted) throw abortError(signal); throw new AppError('SOLVER_START_FAILED', 'The local HTML helper could not start.'); }
  }

  private provision(signal: AbortSignal): Promise<string> {
    const script = fileURLToPath(new URL('../scripts/start-html-solver.ps1', import.meta.url));
    return new Promise((resolve, reject) => {
      const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-PrepareOnly', '-InstallDirectory', path.join(this.config.dataDir, 'html-solver', 'v' + VERSION)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderrBytes = 0, settled = false;
      const finish = (error?: unknown, value?: string) => { if (settled) return; settled = true; signal.removeEventListener('abort', cancel); error ? reject(error) : resolve(value!); };
      const cancel = () => { child.kill(); finish(abortError(signal)); };
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      child.stdout.on('data', (data: Buffer) => { stdout += data.toString(); if (stdout.length > 16_384) { child.kill(); finish(new AppError('SOLVER_INSTALL_FAILED', 'The helper installer returned an invalid response.')); } });
      child.stderr.on('data', (data: Buffer) => { stderrBytes += data.length; if (stderrBytes > 16_384) { child.kill(); finish(new AppError('SOLVER_INSTALL_FAILED', 'The helper installer failed.')); } });
      child.once('error', () => finish(new AppError('SOLVER_INSTALL_FAILED', 'The Windows HTML helper installer could not start.')));
      child.once('close', code => {
        if (code !== 0) return finish(new AppError('SOLVER_INSTALL_FAILED', 'The pinned HTML helper could not be installed. Retry after checking network and disk availability.'));
        try { const result = JSON.parse(stdout.trim()); if (typeof result.executable !== 'string' || !path.isAbsolute(result.executable)) throw 0; finish(undefined, result.executable); }
        catch { finish(new AppError('SOLVER_INSTALL_FAILED', 'The helper installer returned an invalid response.')); }
      });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true; this.lifetime.abort(new AppError('TRANSPORT_CLOSED', 'The HTML transport has closed.'));
    await this.starting?.catch(() => {});
    await this.stopOwned(); this.ready = false;
  }

  private async stopOwned(): Promise<void> {
    const owned = this.owned; this.owned = undefined;
    if (!owned?.pid || owned.exitCode !== null) return;
    if (process.platform !== 'win32') { owned.kill(); return; }
    // PyInstaller, ChromeDriver and Chromium can be child processes on Windows.
    // Stop only this manager's process tree, never a reused helper or personal browser.
    await new Promise<void>(resolve => {
      const killer = spawn('taskkill.exe', ['/PID', String(owned.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      const timer = setTimeout(() => { killer.kill(); owned.kill(); resolve(); }, 5000);
      killer.once('error', () => { clearTimeout(timer); owned.kill(); resolve(); });
      killer.once('close', () => { clearTimeout(timer); resolve(); });
    });
  }
}
