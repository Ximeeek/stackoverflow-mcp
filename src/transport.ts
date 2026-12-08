import { setTimeout as delay } from 'node:timers/promises';
import { createConfig, type Config } from './config.js';
import { AppError, abortError } from './errors.js';
import { SolverManager } from './solver-manager.js';
import { safeURL } from './urls.js';

export interface HtmlDocument {
  html: string;
  requestedUrl: string;
  sourceUrl: string;
  fetchedAt: string;
  cacheHit: boolean;
  cacheAgeMs: number;
  transport: 'http' | 'solver_html';
  httpStatus: number | null;
  httpStatusSource: 'observed' | 'unknown';
  /** Helper-reported source status is not a directly observed native HTTP status. */
  helperReportedHttpStatus?: number;
}
interface Cached { document: HtmlDocument; storedAt: number; bytes: number }
interface Entry {
  url: string; controller: AbortController; caller?: AbortSignal; abort?: () => void;
  deadline: number; timer?: ReturnType<typeof setTimeout>; settled: boolean;
  resolve: (value: HtmlDocument) => void; reject: (error: unknown) => void;
}
type Manager = Pick<SolverManager, 'prepareAccess' | 'status' | 'close'>;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const CHALLENGE_PREFIX_BYTES = 24_000;

function emptyCommentsAllowed(requestedUrl: string, sourceUrl: string, status: number): boolean {
  const requested = /^\/posts\/(\d+)\/comments\/?$/.exec(new URL(requestedUrl).pathname);
  const source = /^\/posts\/(\d+)\/comments\/?$/.exec(new URL(sourceUrl).pathname);
  return status === 200 && !!requested && requested[1] === source?.[1];
}

function sourceError(error: AppError, details: Record<string, unknown>): AppError {
  return new AppError(error.code, error.message, { ...details, ...error.details });
}

export class HtmlTransport {
  private readonly fetchImpl: typeof fetch;
  private readonly manager: Manager;
  private waiting: Entry[] = [];
  private active?: Entry;
  private activeTask?: Promise<void>;
  private closed = false;
  private cache = new Map<string, Cached>();
  private cacheBytes = 0;
  private lastStarted = 0;
  private cooldownUntil = 0;
  private httpRequests = 0;
  private solverRequests = 0;
  private autoUsingSolver = false;
  private cacheHits = 0;

  constructor(readonly config: Config = createConfig(), dependencies: { fetch?: typeof fetch; manager?: Manager } = {}) {
    this.fetchImpl = dependencies.fetch ?? fetch;
    this.manager = dependencies.manager ?? new SolverManager(config, this.fetchImpl);
  }

  status() {
    return {
      configuredTransport: this.config.transport, autoUsingSolver: this.autoUsingSolver, pendingReads: this.waiting.length + Number(!!this.active), queuedReads: this.waiting.length,
      maxPendingReads: 32, httpRequests: this.httpRequests, solverRequests: this.solverRequests, cacheHits: this.cacheHits,
      cacheEntries: this.cache.size, cacheBytes: this.cacheBytes, cacheTtlMs: this.config.cacheTtlMs,
      operationTimeoutMs: this.config.operationTimeoutMs, requestIntervalMs: this.config.requestIntervalMs,
      cooldownRemainingMs: Math.max(0, this.cooldownUntil - Date.now()), persistentContentStorage: false,
      cookiesExported: false, helper: this.manager.status(),
    };
  }

  async prepareAccess(signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (this.closed) throw new AppError('TRANSPORT_CLOSED', 'The HTML transport has closed.');
    return this.manager.prepareAccess(signal);
  }

  async get(input: string, options: { fresh?: boolean; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<HtmlDocument> {
    const url = safeURL(input);
    if (this.closed) throw new AppError('TRANSPORT_CLOSED', 'The HTML transport has closed.');
    if (options.signal?.aborted) throw abortError(options.signal);
    const cached = this.cache.get(url);
    if (!options.fresh && cached && Date.now() - cached.storedAt < this.config.cacheTtlMs) {
      this.cacheHits++; this.cache.delete(url); this.cache.set(url, cached);
      return { ...cached.document, cacheHit: true, cacheAgeMs: Date.now() - cached.storedAt };
    }
    if (cached && Date.now() - cached.storedAt >= this.config.cacheTtlMs) { this.cache.delete(url); this.cacheBytes -= cached.bytes; }
    if (this.waiting.length + Number(!!this.active) >= 32) throw new AppError('CLIENT_BUSY', 'The HTML read queue is full. Retry after pending reads finish.');
    const budget=Math.min(this.config.operationTimeoutMs,options.timeoutMs ?? this.config.operationTimeoutMs);
    if(!Number.isFinite(budget) || budget<1) throw new AppError('INVALID_INPUT','A read deadline must be a positive number.');
    return new Promise((resolve, reject) => {
      const entry: Entry = { url, controller: new AbortController(), caller: options.signal, deadline: Date.now() + budget, settled: false, resolve, reject };
      entry.abort = () => this.interrupt(entry, options.signal ? abortError(options.signal) : new AppError('CANCELLED', 'The operation was cancelled.'));
      entry.caller?.addEventListener('abort', entry.abort, { once: true });
      entry.timer = setTimeout(() => this.interrupt(entry, new AppError('OPERATION_TIMEOUT', 'The complete HTML read exceeded its deadline, including queue wait.')), budget);
      this.waiting.push(entry); this.pump();
    });
  }

  private interrupt(entry: Entry, error: AppError): void {
    if (entry.settled) return;
    entry.controller.abort(error); this.finish(entry, error);
  }
  private finish(entry: Entry, error?: unknown, value?: HtmlDocument): void {
    if (entry.settled) return;
    entry.settled = true; clearTimeout(entry.timer);
    if (entry.abort) entry.caller?.removeEventListener('abort', entry.abort);
    const i = this.waiting.indexOf(entry); if (i >= 0) this.waiting.splice(i, 1);
    if (error) entry.reject(error); else entry.resolve(value!);
  }
  private pump(): void {
    if (this.closed || this.active || !this.waiting.length) return;
    const entry = this.waiting.shift()!; this.active = entry;
    this.activeTask = this.perform(entry).then(value => this.finish(entry, undefined, value), error => this.finish(entry, error)).finally(() => { this.active = undefined; this.pump(); });
  }
  private async perform(entry: Entry): Promise<HtmlDocument> {
    const signal = entry.controller.signal;
    if (signal.aborted) throw abortError(signal);
    if (Date.now() >= entry.deadline) throw new AppError('OPERATION_TIMEOUT', 'The complete HTML read exceeded its deadline, including queue wait.');
    if (this.cooldownUntil > Date.now()) throw new AppError('RATE_LIMITED', 'Stack Overflow requested a read cooldown.', { retryAfterMs: this.cooldownUntil - Date.now() });
    const pause = Math.max(0, this.lastStarted + this.config.requestIntervalMs - Date.now());
    if (pause) try { await delay(pause, undefined, { signal }); } catch { throw abortError(signal); }
    if (signal.aborted) throw abortError(signal);
    if (Date.now() >= entry.deadline) throw new AppError('OPERATION_TIMEOUT', 'The complete HTML read exceeded its deadline, including queue wait.');
    this.lastStarted = Date.now();
    let result: HtmlDocument;
    if (this.config.transport === 'solver' || this.autoUsingSolver) result = await this.solver(entry);
    else {
      try { result = await this.http(entry); }
      catch (error) {
        if (this.config.transport !== 'auto' || !(error instanceof AppError) || error.code !== 'CHALLENGE_REQUIRED') throw error;
        result = await this.solver(entry);
        // A successful browser recovery establishes the usable transport for
        // this process. Mixing it with fresh anonymous HTTP probes can trigger
        // source throttling even while browser reads remain available.
        this.autoUsingSolver = true;
      }
    }
    if (signal.aborted) throw abortError(signal);
    if (!this.closed) this.remember(entry.url, result);
    return result;
  }

  private async http(entry: Entry): Promise<HtmlDocument> {
    const signal = AbortSignal.any([entry.controller.signal, AbortSignal.timeout(Math.min(this.config.timeoutMs, Math.max(1, entry.deadline - Date.now())))]);
    let sourceUrl = entry.url;
    let httpStatus: number | null = null;
    try {
      for (let hop = 0; hop <= 5; hop++) {
        this.httpRequests++;
        const response = await abortable(this.fetchImpl(sourceUrl, { method: 'GET', redirect: 'manual', credentials: 'omit', signal, headers: { Accept: 'text/html,application/atom+xml,application/xml;q=0.9,text/plain;q=0.5', 'User-Agent': this.config.userAgent } }), signal);
        httpStatus = response.status;
        if (response.headers.get('cf-mitigated')?.trim().toLowerCase() === 'challenge') {
          void response.body?.cancel().catch(() => {});
          throw new AppError('CHALLENGE_REQUIRED', 'Stack Overflow requires unattended browser verification.');
        }
        if (response.status === 429) {
          // Cloudflare can use 429 for verification rather than source throttling.
          // Inspect only bounded page chrome; never mistake post prose for a challenge.
          let prefix = '';
          try { prefix = await this.bodyPrefix(response, CHALLENGE_PREFIX_BYTES, signal); }
          catch (error) { if (signal.aborted) throw error; /* A broken body does not erase the observed 429. */ }
          identifyPage(prefix, response.status);
          throw this.rateLimit(response.headers.get('retry-after'));
        }
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          void response.body?.cancel().catch(() => {});
          const location = response.headers.get('location');
          if (!location || hop === 5) throw new AppError('UNSAFE_REDIRECT', 'Stack Overflow returned an unsupported redirect.');
          const destination = new URL(location, sourceUrl);
          if (destination.hostname === 'stackoverflow.com' && /^(?:\/cdn-cgi\/challenge|\/(?:nocaptcha|captcha|human-verification)(?:\/|$))/i.test(destination.pathname)) throw new AppError('CHALLENGE_REQUIRED', 'Stack Overflow requires unattended browser verification.');
          try { sourceUrl = safeURL(destination.href); } catch { throw new AppError('UNSAFE_REDIRECT', 'Stack Overflow redirected outside supported public read routes.'); }
          continue;
        }
        const body = await this.body(response, this.config.maxResponseBytes, signal);
        identifyPage(body, response.status, response.headers);
        if (response.status === 404 || response.status === 410) throw new AppError('NOT_FOUND', 'The requested Stack Overflow document is unavailable.', { httpStatus: response.status });
        if ([401, 403].includes(response.status)) throw new AppError('ACCESS_DENIED', 'Stack Overflow denied access to this public document.', { httpStatus: response.status });
        if (!response.ok) throw new AppError('UPSTREAM_ERROR', 'Stack Overflow returned an unsuccessful response.', { httpStatus: response.status });
        const type = response.headers.get('content-type') || '';
        if (!/^(?:text\/html|application\/(?:atom\+xml|rss\+xml|xml|xhtml\+xml)|text\/xml)\b/i.test(type) && !(sourceUrl.includes('/view-source') && /^text\/plain\b/i.test(type))) throw new AppError('UNEXPECTED_CONTENT', 'Stack Overflow did not return a supported public document.');
        if (!body.trim() && !emptyCommentsAllowed(entry.url, sourceUrl, response.status)) throw new AppError('EMPTY_RESPONSE', 'Stack Overflow returned an empty document.');
        return { html: body, requestedUrl: entry.url, sourceUrl, fetchedAt: new Date().toISOString(), cacheHit: false, cacheAgeMs: 0, transport: 'http', httpStatus: response.status, httpStatusSource: 'observed' };
      }
      throw new AppError('UNSAFE_REDIRECT', 'Stack Overflow exceeded the supported redirect count.');
    } catch (error) {
      if (entry.controller.signal.aborted) throw abortError(entry.controller.signal);
      if (Date.now() >= entry.deadline) throw new AppError('OPERATION_TIMEOUT', 'The complete HTML read exceeded its deadline, including queue wait.');
      if (error instanceof AppError) throw sourceError(error, { requestedUrl: entry.url, sourceUrl, transport: 'http', httpStatus, httpStatusSource: httpStatus === null ? 'unknown' : 'observed' });
      if (signal.aborted) throw new AppError('TIMEOUT', 'The Stack Overflow HTTP read exceeded its deadline.');
      throw new AppError('NETWORK_ERROR', 'The Stack Overflow HTTP read failed.');
    }
  }

  private async solver(entry: Entry): Promise<HtmlDocument> {
    await abortable(this.manager.prepareAccess(entry.controller.signal), entry.controller.signal);
    if (entry.controller.signal.aborted) throw abortError(entry.controller.signal);
    const remaining = Math.max(1, Math.min(120_000, entry.deadline - Date.now() - 1000));
    const signal = AbortSignal.any([entry.controller.signal,AbortSignal.timeout(remaining+1000)]);
    let sourceUrl: string | undefined;
    let helperReportedHttpStatus: number | undefined;
    try {
      this.solverRequests++;
      const response = await abortable(this.fetchImpl(this.config.solverURL, {
        method: 'POST', redirect: 'error', credentials: 'omit', signal,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ cmd: 'request.get', url: entry.url, maxTimeout: remaining }),
      }), signal);
      if (response.status === 429) { void response.body?.cancel().catch(() => {}); throw this.rateLimit(response.headers.get('retry-after')); }
      if (!/^application\/json\b/i.test(response.headers.get('content-type') || '')) { void response.body?.cancel().catch(() => {}); throw new AppError('SOLVER_UNAVAILABLE', 'The local HTML helper did not return its supported JSON response.'); }
      const body = await this.body(response, 6 * this.config.maxResponseBytes + 65_536, signal);
      let value: unknown; try { value = JSON.parse(body); } catch { throw new AppError('SOLVER_INVALID_RESPONSE', 'The local HTML helper returned invalid JSON.'); }
      if (!response.ok || !object(value) || value.status !== 'ok') throw new AppError('SOLVER_FAILED', 'The local helper could not obtain the public Stack Overflow document.');
      const solution = value.solution;
      if (!object(solution) || typeof solution.response !== 'string' || typeof solution.url !== 'string' || !Number.isInteger(solution.status) || (solution.status as number) < 100 || (solution.status as number) > 599) throw new AppError('SOLVER_INVALID_RESPONSE', 'The local HTML helper omitted a valid source document.');
      if (Buffer.byteLength(solution.response) > this.config.maxResponseBytes) throw new AppError('RESPONSE_TOO_LARGE', 'The rendered Stack Overflow document exceeds its byte limit.');
      helperReportedHttpStatus = solution.status as number;
      try {
        const final = new URL(solution.url);
        if (final.hostname === 'stackoverflow.com' && /^(?:\/cdn-cgi\/challenge|\/(?:nocaptcha|captcha|human-verification)(?:\/|$))/i.test(final.pathname)) throw new AppError('CHALLENGE_UNRESOLVED', 'The helper returned an unresolved verification page.');
        sourceUrl = safeURL(solution.url);
      } catch (error) { if (error instanceof AppError && error.code === 'CHALLENGE_UNRESOLVED') throw error; throw new AppError('UNSAFE_REDIRECT', 'The HTML helper reached an unsupported public read route.'); }
      try { identifyPage(solution.response, solution.status as number); }
      catch (error) { if (error instanceof AppError && error.code === 'CHALLENGE_REQUIRED') throw new AppError('CHALLENGE_UNRESOLVED', 'The helper returned an unresolved verification page.'); throw error; }
      if ((solution.status as number) === 429) throw this.rateLimit();
      if ([404, 410].includes(solution.status as number)) throw new AppError('NOT_FOUND', 'The requested Stack Overflow document is unavailable.');
      if ([401, 403].includes(solution.status as number)) throw new AppError('ACCESS_DENIED', 'Stack Overflow denied the helper access to this public document.');
      if ((solution.status as number) >= 400 || !solution.response.trim() && !emptyCommentsAllowed(entry.url, sourceUrl, solution.status as number)) throw new AppError('SOLVER_FAILED', 'The helper did not return a readable public document.');
      return { html: solution.response, requestedUrl: entry.url, sourceUrl, fetchedAt: new Date().toISOString(), cacheHit: false, cacheAgeMs: 0, transport: 'solver_html', httpStatus: null, httpStatusSource: 'unknown', helperReportedHttpStatus };
    } catch (error) {
      if (signal.aborted) throw abortError(signal);
      if (error instanceof AppError) throw sourceError(error, { requestedUrl: entry.url, ...(sourceUrl ? { sourceUrl } : {}), transport: 'solver_html', httpStatus: null, httpStatusSource: 'unknown', ...(helperReportedHttpStatus === undefined ? {} : { helperReportedHttpStatus }) });
      throw new AppError('SOLVER_UNAVAILABLE', 'The local HTML helper request failed.');
    }
  }

  private async bodyPrefix(response: Response, limit: number, signal: AbortSignal): Promise<string> {
    if (!response.body) return '';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (bytes < limit) {
        const result = await abortable(reader.read(), signal);
        if (result.done) break;
        const chunk = result.value.subarray(0, limit - bytes);
        chunks.push(chunk); bytes += chunk.byteLength;
      }
      // A prefix can end within a UTF-8 sequence. Replacement at that boundary
      // cannot create an ASCII challenge marker and must not erase a real 429.
      return new TextDecoder().decode(Buffer.concat(chunks, bytes));
    } finally { void reader.cancel().catch(() => {}); try { reader.releaseLock(); } catch { /* An aborted read can still be draining. */ } }
  }

  private async body(response: Response, limit: number, signal: AbortSignal): Promise<string> {
    if (!response.body) throw new AppError('EMPTY_RESPONSE', 'The upstream read returned no document body.');
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > limit) { void response.body.cancel().catch(() => {}); throw new AppError('RESPONSE_TOO_LARGE', 'The upstream document exceeds its byte limit.'); }
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
    try {
      for (;;) {
        const result = await abortable(reader.read(), signal);
        if (result.done) break;
        bytes += result.value.byteLength;
        if (bytes > limit) throw new AppError('RESPONSE_TOO_LARGE', 'The upstream document exceeds its byte limit.');
        chunks.push(result.value);
      }
      return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes));
    } finally { void reader.cancel().catch(() => {}); try { reader.releaseLock(); } catch { /* An aborted native read can still be draining. */ } }
  }
  private rateLimit(header?: string | null): AppError {
    const seconds = header && /^\d+$/.test(header) ? Number(header) * 1000 : header ? Date.parse(header) - Date.now() : 60_000;
    const retryAfterMs = Math.max(1000, Number.isFinite(seconds) ? Math.min(Number.MAX_SAFE_INTEGER-Date.now(),seconds) : 60_000);
    this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + retryAfterMs);
    return new AppError('RATE_LIMITED', 'Stack Overflow requested a read cooldown.', { retryAfterMs });
  }
  private remember(url: string, document: HtmlDocument): void {
    const old = this.cache.get(url); if (old) { this.cacheBytes -= old.bytes; this.cache.delete(url); }
    const bytes = Buffer.byteLength(document.html) + Buffer.byteLength(JSON.stringify({ ...document, html: '' }));
    if (!this.config.cacheTtlMs || !this.config.maxCacheEntries || bytes > this.config.maxCacheBytes) return;
    this.cache.set(url, { document: { ...document }, storedAt: Date.now(), bytes }); this.cacheBytes += bytes;
    while (this.cache.size > this.config.maxCacheEntries || this.cacheBytes > this.config.maxCacheBytes) { const key = this.cache.keys().next().value!; this.cacheBytes -= this.cache.get(key)!.bytes; this.cache.delete(key); }
  }
  clearCache(): number { const count = this.cache.size; this.cache.clear(); this.cacheBytes = 0; return count; }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const entry of [...this.waiting, ...(this.active ? [this.active] : [])]) this.interrupt(entry, new AppError('TRANSPORT_CLOSED', 'The HTML transport has closed.'));
    await this.activeTask; await this.manager.close(); this.clearCache();
  }
}

function identifyPage(body: string, status: number, headers?: Headers): void {
  // Restrict challenge markers to page chrome; arbitrary post prose can mention Cloudflare.
  const head = body.slice(0, 24_000);
  if (headers?.get('cf-mitigated')?.trim().toLowerCase() === 'challenge' || /<title[^>]*>\s*(?:Just a moment|Attention Required|Security Verification|Human verification)[^<]*<\/title>/i.test(head) || /\bid=["']challenge-(?:running|stage)["']/i.test(head) || (status >= 400 && /\/cdn-cgi\/challenge-platform\//i.test(head))) throw new AppError('CHALLENGE_REQUIRED', 'Stack Overflow requires unattended browser verification.');
  if (/<title[^>]*>\s*(?:Human verification|Captcha)[^<]*<\/title>/i.test(head)) throw new AppError('CHALLENGE_REQUIRED', 'Stack Overflow requires unattended browser verification.');
}

async function abortable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw abortError(signal);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(abortError(signal));
    signal.addEventListener('abort', abort, { once: true });
    task.then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}
