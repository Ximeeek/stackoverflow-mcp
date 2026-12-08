import { load } from 'cheerio';
import { setTimeout as delay } from 'node:timers/promises';
import { createConfig, type Config } from './config.js';
import { AppError, abortError } from './errors.js';

const ENDPOINT = 'https://api.stackexchange.com/2.3/search/advanced';
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PENDING = 16;

export interface DiscoveryInput {
  query?: string;
  tagged?: string[];
  title?: string;
  sort?: 'relevance' | 'activity' | 'votes' | 'creation';
  page?: number;
  pageSize?: number;
  accepted?: boolean;
  answers?: number;
  /** The API's min is a score only when sort=votes. Other sorts are rejected. */
  minScore?: number;
  fromDate?: string;
  toDate?: string;
}

export interface DiscoveryItem {
  id: number;
  kind: 'question';
  questionId: number;
  answerId: null;
  url: string;
  title: string;
  excerpt: null;
  score: number;
  answerCount: number;
  accepted: boolean;
  acceptedAnswerId: number | null;
  author: { id: number | null; name: string; url: string | null } | null;
  createdAt: string;
  editedAt: string | null;
  lastActivityAt: string;
  tags: string[];
  license: { name: string | null; url: string | null; source: 'api' | 'unknown' };
}

export interface TagDiscoveryItem {
  name: string;
  url: string;
  questionCount: number;
  questionCountRaw: string;
  questionCountApproximate: false;
  excerpt: '';
}

export interface DiscoveryResult<T = DiscoveryItem> {
  items: T[];
  pagination: { page: number; nextPage: number | null; nextUrl: null };
  hasMore: boolean;
  quotaRemaining: number | null;
  quotaMax: number | null;
  backoffSeconds: number;
  source: {
    sourceType: 'stackexchange_api';
    requestedUrl: string;
    sourceUrl: string;
    fetchedAt: string;
    cacheHit: false;
    cacheAgeMs: 0;
    httpStatus: number;
    httpStatusSource: 'observed';
    untrustedContent: true;
  };
  limitations: string[];
}

interface Entry {
  url: string;
  page: number;
  controller: AbortController;
  caller?: AbortSignal;
  abort?: () => void;
  timer?: ReturnType<typeof setTimeout>;
  deadline: number;
  settled: boolean;
  decode: (value: unknown) => unknown;
  limitations: string[];
  resolve: (value: DiscoveryResult<unknown>) => void;
  reject: (error: unknown) => void;
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const invalid = (message: string): never => { throw new AppError('INVALID_INPUT', message); };
const parseError = (): never => { throw new AppError('API_PARSE_ERROR', 'The Stack Exchange discovery response did not contain the expected data.'); };

function utcSeconds(value: string, field: string): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d))?$/.test(value)) invalid(`${field} must be YYYY-MM-DD or an ISO timestamp with an explicit timezone.`);
  const calendar = value.slice(0, 10);
  const midnight = new Date(`${calendar}T00:00:00.000Z`);
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== calendar) invalid(`${field} contains an invalid calendar date.`);
  const milliseconds = Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value);
  if (!Number.isFinite(milliseconds) || milliseconds < 0) invalid(`${field} must be a valid date on or after 1970-01-01.`);
  return Math.floor(milliseconds / 1000);
}

function buildURL(input: DiscoveryInput): { url: string; page: number } {
  const target = new URL(ENDPOINT);
  const sort = input.sort ?? 'relevance';
  if (!['relevance', 'activity', 'votes', 'creation'].includes(sort)) invalid('Discovery sort must be relevance, activity, votes or creation.');
  const page = input.page ?? 1;
  const pageSize = input.pageSize ?? 20;
  if (!Number.isSafeInteger(page) || page < 1 || page > 10_000) invalid('Discovery page must be an integer between 1 and 10000.');
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) invalid('Discovery pageSize must be an integer between 1 and 100.');
  target.searchParams.set('site', 'stackoverflow');
  target.searchParams.set('filter', 'default');
  target.searchParams.set('sort', sort);
  target.searchParams.set('order', 'desc');
  target.searchParams.set('page', String(page));
  target.searchParams.set('pagesize', String(pageSize));
  for (const [field, parameter, maximum] of [['query', 'q', 1000], ['title', 'title', 300]] as const) {
    const value = input[field];
    if (value !== undefined) {
      if (typeof value !== 'string' || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) invalid(`${field} must be bounded plain text without control characters.`);
      if (value.trim()) target.searchParams.set(parameter, value.trim());
    }
  }
  if (input.tagged !== undefined) {
    if (!Array.isArray(input.tagged) || input.tagged.length < 1 || input.tagged.length > 5 || !input.tagged.every(tag => typeof tag === 'string' && tag.length <= 80 && /^[a-zA-Z0-9.+#_-]+$/.test(tag))) invalid('tagged must contain between one and five native tag names.');
    target.searchParams.set('tagged', [...new Set(input.tagged)].join(';'));
  }
  if (input.accepted !== undefined) {
    if (typeof input.accepted !== 'boolean') invalid('accepted must be true or false.');
    target.searchParams.set('accepted', String(input.accepted));
  }
  if (input.answers !== undefined) {
    if (!nonnegative(input.answers) || input.answers > 1_000_000) invalid('answers must be a nonnegative minimum answer count.');
    target.searchParams.set('answers', String(input.answers));
  }
  if (input.minScore !== undefined) {
    if (sort !== 'votes') invalid('minScore is supported only with sort=votes; the API min parameter has different meanings for other sorts.');
    if (!Number.isSafeInteger(input.minScore) || Math.abs(input.minScore) > 1_000_000_000) invalid('minScore must be an integer between -1000000000 and 1000000000.');
    target.searchParams.set('min', String(input.minScore));
  }
  const from = input.fromDate === undefined ? null : utcSeconds(input.fromDate, 'fromDate');
  const to = input.toDate === undefined ? null : utcSeconds(input.toDate, 'toDate');
  if (from !== null && to !== null && from > to) invalid('fromDate must not be after toDate.');
  if (from !== null) target.searchParams.set('fromdate', String(from));
  if (to !== null) target.searchParams.set('todate', String(to));
  return { url: target.href, page };
}

function iso(value: unknown): string {
  if (!nonnegative(value)) return parseError();
  const timestamp = new Date(value * 1000);
  if (!Number.isFinite(timestamp.getTime())) return parseError();
  return timestamp.toISOString();
}

function nativeURL(value: unknown, kind: 'question' | 'user', id?: number): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'stackoverflow.com' || url.username || url.password || url.port) return null;
    const match = url.pathname.match(kind === 'question' ? /^\/(?:questions|q)\/(\d+)(?:\/[^/]*)?\/?$/ : /^\/users\/(-?\d+)(?:\/[^/]*)?\/?$/);
    if (!match || (id !== undefined && Number(match[1]) !== id)) return null;
    url.search = ''; url.hash = '';
    return url.href;
  } catch { return null; }
}

function normalized(raw: unknown): DiscoveryItem {
  if (!object(raw) || !positive(raw.question_id) || typeof raw.title !== 'string' || raw.title.length > 10000 || !Number.isSafeInteger(raw.score) || !nonnegative(raw.answer_count)
    || !Array.isArray(raw.tags) || raw.tags.length > 100 || !raw.tags.every(tag => typeof tag === 'string' && tag.length <= 200)) return parseError();
  const sourceUrl = nativeURL(raw.link, 'question', raw.question_id);
  if (!sourceUrl) return parseError();
  if (raw.accepted_answer_id !== undefined && !positive(raw.accepted_answer_id)) return parseError();
  const owner = object(raw.owner) && typeof raw.owner.display_name === 'string' ? raw.owner : null;
  const ownerId = owner && positive(owner.user_id) ? owner.user_id : null;
  const licenseName = typeof raw.content_license === 'string' && raw.content_license.length <= 200 ? raw.content_license : null;
  const licenseVersion = licenseName?.match(/^CC BY-SA (\d\.\d)$/i)?.[1];
  return {
    id: raw.question_id, kind: 'question', questionId: raw.question_id, answerId: null,
    url: sourceUrl, title: load(raw.title, {}, false).text(), excerpt: null,
    score: raw.score as number, answerCount: raw.answer_count,
    accepted: positive(raw.accepted_answer_id), acceptedAnswerId: positive(raw.accepted_answer_id) ? raw.accepted_answer_id : null,
    author: owner ? { id: ownerId, name: load(String(owner.display_name), {}, false).text(), url: nativeURL(owner.link, 'user', ownerId ?? undefined) } : null,
    createdAt: iso(raw.creation_date), editedAt: raw.last_edit_date === undefined ? null : iso(raw.last_edit_date),
    lastActivityAt: iso(raw.last_activity_date), tags: raw.tags as string[],
    license: { name: licenseName, url: licenseVersion ? `https://creativecommons.org/licenses/by-sa/${licenseVersion}/` : null, source: licenseName ? 'api' : 'unknown' }
  };
}

function questionLimitations(linked = false): string[] {
  return [
    'Supplementary official API discovery, not native HTML search. Results contain question summaries only; no question bodies, answers or comments are substituted.',
    linked
      ? 'Linked questions come from the official API relationship endpoint; native sidebar/listing equivalence is not established.'
      : 'API query semantics differ from native Stack Overflow search syntax. Use tagged/title/accepted/answers/date filters explicitly; arbitrary native operators are not translated by this client.',
    'Keyless API quotas, backoff and upstream result limits apply. hasMore and nextPage describe this response, not exhaustive corpus coverage.',
    'An accepted answer is reported only when accepted_answer_id exists; is_answered alone does not establish acceptance. Read original posts through the HTML tools.',
    'Date filters are UTC seconds; a YYYY-MM-DD boundary means midnight UTC. minScore is supported only with sort=votes.'
  ];
}

function normalizedTag(raw: unknown, query: string): TagDiscoveryItem {
  if (!object(raw) || typeof raw.name !== 'string' || raw.name.length > 80
    || !/^[a-zA-Z0-9.+#_-]+$/.test(raw.name) || !nonnegative(raw.count)
    || !raw.name.toLowerCase().includes(query.toLowerCase())) return parseError();
  return {
    name: raw.name, url: `https://stackoverflow.com/questions/tagged/${encodeURIComponent(raw.name)}`,
    questionCount: raw.count, questionCountRaw: String(raw.count), questionCountApproximate: false, excerpt: ''
  };
}

/** Explicit supplementary discovery only. Original posts still come from HTML. */
export class DiscoveryClient {
  private readonly fetchImpl: typeof fetch;
  private waiting: Entry[] = [];
  private active?: Entry;
  private activeTask?: Promise<void>;
  private closed = false;
  private cooldownUntil = 0;
  private quotaRemaining: number | null = null;
  private quotaMax: number | null = null;
  private requests = 0;
  private lastStarted = 0;

  constructor(readonly config: Config = createConfig(), fetchImpl: typeof fetch = fetch) { this.fetchImpl = fetchImpl; }

  status() {
    return {
      sourceType: 'stackexchange_api', endpoint: ENDPOINT, keyless: true, networkTested: this.requests > 0,
      pendingReads: this.waiting.length + Number(!!this.active), maxPendingReads: MAX_PENDING, requests: this.requests,
      cooldownRemainingMs: Math.max(0, this.cooldownUntil - Date.now()), quotaRemaining: this.quotaRemaining,
      quotaMax: this.quotaMax, quotaExhausted: this.quotaRemaining === 0, cachesResponses: false,
      bodyReadsSupported: false, closed: this.closed
    };
  }

  async search(input: DiscoveryInput = {}, signal?: AbortSignal): Promise<DiscoveryResult> {
    return this.enqueue({ ...buildURL(input), decode: normalized, limitations: questionLimitations() }, signal);
  }

  async linked(questionId: number, page = 1, pageSize = 50, signal?: AbortSignal): Promise<DiscoveryResult> {
    if (!positive(questionId)) invalid('questionId must be a positive safe integer.');
    const request = buildURL({ sort: 'votes', page, pageSize });
    const target = new URL(request.url);
    target.pathname = `/2.3/questions/${questionId}/linked`;
    return this.enqueue({ url: target.href, page: request.page, decode: normalized, limitations: questionLimitations(true) }, signal);
  }

  async tags(query: string, sort: 'popular' | 'name' | 'new' = 'popular', page = 1, pageSize = 50, signal?: AbortSignal): Promise<DiscoveryResult<TagDiscoveryItem>> {
    if (typeof query !== 'string' || !query.trim() || query.length > 100 || /[\u0000-\u001f\u007f]/.test(query)) invalid('Tag query must be nonempty text of at most 100 characters without control characters.');
    if (!['popular', 'name', 'new'].includes(sort)) invalid('Tag discovery sort must be popular, name or new.');
    const filter = query.trim();
    const request = buildURL({ page, pageSize });
    const target = new URL(request.url);
    target.pathname = '/2.3/tags';
    target.searchParams.set('inname', filter);
    target.searchParams.set('sort', sort === 'new' ? 'creation' : sort);
    target.searchParams.set('order', sort === 'name' ? 'asc' : 'desc');
    return this.enqueue({ url: target.href, page: request.page, decode: raw => normalizedTag(raw, filter), limitations: [
      'Official Stack Exchange API tag discovery with the explicit inname tag-name filter; this is not a native HTML directory response.',
      'Tag question counts are API counts. Tag wiki excerpts are not supplied; an empty excerpt does not establish an absent wiki.',
      'Keyless API quotas, backoff and upstream result limits apply. hasMore and nextPage describe this response, not exhaustive corpus coverage.'
    ] }, signal);
  }

  private async enqueue<T>(request: { url: string; page: number; decode: (value: unknown) => T; limitations: string[] }, signal?: AbortSignal): Promise<DiscoveryResult<T>> {
    if (this.closed) throw new AppError('TRANSPORT_CLOSED', 'The supplementary discovery client has closed.');
    if (signal?.aborted) throw abortError(signal);
    this.checkAdmission();
    if (this.waiting.length + Number(!!this.active) >= MAX_PENDING) throw new AppError('CLIENT_BUSY', 'The supplementary discovery queue is full. Retry after pending reads finish.');
    return new Promise((resolve, reject) => {
      const entry: Entry = { ...request, controller: new AbortController(), caller: signal, deadline: Date.now() + this.config.operationTimeoutMs, settled: false,
        // Queue entries erase their item type; each request retains its decoder.
        resolve: value => resolve(value as DiscoveryResult<T>), reject };
      entry.abort = () => this.interrupt(entry, abortError(signal!));
      signal?.addEventListener('abort', entry.abort, { once: true });
      entry.timer = setTimeout(() => this.interrupt(entry, new AppError('OPERATION_TIMEOUT', 'The supplementary discovery deadline expired, including queue wait.')), this.config.operationTimeoutMs);
      this.waiting.push(entry); this.pump();
    });
  }

  private checkAdmission() {
    if (this.quotaRemaining === 0) throw new AppError('API_QUOTA_EXHAUSTED', 'The keyless Stack Exchange API quota is exhausted. No further API requests will be sent by this process.', { quotaRemaining: 0 });
    if (this.cooldownUntil > Date.now()) throw new AppError('API_BACKOFF', 'The Stack Exchange API requested a discovery cooldown.', { retryAfterSeconds: Math.ceil((this.cooldownUntil - Date.now()) / 1000) });
  }

  private interrupt(entry: Entry, error: AppError) { if (!entry.settled) { entry.controller.abort(error); this.finish(entry, error); } }
  private finish(entry: Entry, error?: unknown, value?: DiscoveryResult<unknown>) {
    if (entry.settled) return;
    entry.settled = true; clearTimeout(entry.timer);
    if (entry.abort) entry.caller?.removeEventListener('abort', entry.abort);
    const index = this.waiting.indexOf(entry); if (index >= 0) this.waiting.splice(index, 1);
    if (error) entry.reject(error); else entry.resolve(value!);
  }
  private pump() {
    if (this.closed || this.active || !this.waiting.length) return;
    const entry = this.waiting.shift()!; this.active = entry;
    this.activeTask = this.perform(entry).then(result => this.finish(entry, undefined, result), error => this.finish(entry, error)).finally(() => { this.active = undefined; this.pump(); });
  }

  private async perform(entry: Entry): Promise<DiscoveryResult<unknown>> {
    this.checkAdmission();
    const pause = Math.max(0, this.lastStarted + this.config.requestIntervalMs - Date.now());
    if (pause) try { await delay(pause, undefined, { signal: entry.controller.signal }); } catch { throw abortError(entry.controller.signal); }
    if (entry.controller.signal.aborted) throw abortError(entry.controller.signal);
    if (Date.now() >= entry.deadline) throw new AppError('OPERATION_TIMEOUT', 'The supplementary discovery deadline expired, including queue wait.');
    this.checkAdmission(); this.lastStarted = Date.now(); this.requests++;
    const signal = AbortSignal.any([entry.controller.signal, AbortSignal.timeout(Math.min(this.config.timeoutMs, Math.max(1, entry.deadline - Date.now())))]);
    try {
      const response = await withAbort(() => this.fetchImpl(entry.url, { method: 'GET', redirect: 'manual', credentials: 'omit', signal, headers: { Accept: 'application/json', 'User-Agent': this.config.userAgent } }), signal);
      if (response.status === 429) this.applyRetryAfter(response.headers.get('retry-after'));
      if (response.status >= 300 && response.status < 400) { void response.body?.cancel().catch(() => {}); throw new AppError('API_REDIRECT', 'The Stack Exchange API redirected outside the fixed discovery endpoint.'); }
      let data: unknown;
      const body = await this.body(response, signal);
      try { data = JSON.parse(body); } catch {
        if (response.status === 429) throw this.rateLimited();
        if (!response.ok) throw new AppError('API_UPSTREAM_ERROR', 'The Stack Exchange discovery endpoint returned an unsuccessful response.', { httpStatus: response.status });
        return parseError();
      }
      if (!object(data)) { if (response.status === 429) throw this.rateLimited(); return parseError(); }
      if (nonnegative(data.quota_remaining)) this.quotaRemaining = data.quota_remaining;
      if (nonnegative(data.quota_max)) this.quotaMax = data.quota_max;
      const backoff = nonnegative(data.backoff) ? data.backoff : 0;
      if (backoff) this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + backoff * 1000);
      // The last successful response is still useful when it consumes the final
      // quota unit. Retain it; subsequent admissions (including queued reads)
      // are blocked. Error responses with exhausted quota remain explicit.
      if (this.quotaRemaining === 0 && (!response.ok || data.error_id !== undefined)) this.checkAdmission();
      if (response.status === 429) throw this.rateLimited();
      if (!response.ok || data.error_id !== undefined) throw new AppError('API_ERROR', 'The Stack Exchange API rejected the discovery request.', {
        httpStatus: response.status, ...(nonnegative(data.error_id) ? { errorId: data.error_id } : {}),
        backoffSeconds: backoff, quotaRemaining: this.quotaRemaining
      });
      if (!Array.isArray(data.items) || data.items.length > 100 || typeof data.has_more !== 'boolean') return parseError();
      const items = data.items.map(entry.decode);
      if (signal.aborted) throw abortError(signal);
      if (Date.now() >= entry.deadline) throw new AppError('OPERATION_TIMEOUT', 'The supplementary discovery deadline expired, including response processing.');
      return {
        items, pagination: { page: entry.page, nextPage: data.has_more ? entry.page + 1 : null, nextUrl: null },
        hasMore: data.has_more, quotaRemaining: this.quotaRemaining, quotaMax: this.quotaMax, backoffSeconds: backoff,
        source: { sourceType: 'stackexchange_api', requestedUrl: entry.url, sourceUrl: entry.url, fetchedAt: new Date().toISOString(), cacheHit: false, cacheAgeMs: 0, httpStatus: response.status, httpStatusSource: 'observed', untrustedContent: true },
        limitations: entry.limitations
      };
    } catch (error) {
      if (entry.controller.signal.aborted) throw abortError(entry.controller.signal);
      if (error instanceof AppError) throw error;
      if (signal.aborted) throw new AppError('TIMEOUT', 'The supplementary discovery HTTP read exceeded its deadline.');
      throw new AppError('API_NETWORK_ERROR', 'The Stack Exchange discovery request failed.');
    }
  }

  private applyRetryAfter(header: string | null) {
    const milliseconds = header && /^\d+$/.test(header) ? Math.min(Number(header), Number.MAX_SAFE_INTEGER) * 1000 : header ? Date.parse(header) - Date.now() : 60_000;
    this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + Math.max(1000, Number.isFinite(milliseconds) ? milliseconds : 60_000));
  }
  private rateLimited() { return new AppError('API_RATE_LIMITED', 'The Stack Exchange API rate-limited discovery.', { retryAfterSeconds: Math.max(1, Math.ceil((this.cooldownUntil - Date.now()) / 1000)) }); }

  private async body(response: Response, signal: AbortSignal): Promise<string> {
    if (!response.body) return parseError();
    const limit = Math.min(MAX_BYTES, this.config.maxResponseBytes);
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > limit) { void response.body.cancel().catch(() => {}); throw new AppError('RESPONSE_TOO_LARGE', 'The discovery response exceeds its byte limit.'); }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = []; let bytes = 0;
    try {
      for (;;) {
        const item = await withAbort(() => reader.read(), signal);
        if (item.done) break;
        bytes += item.value.byteLength;
        if (bytes > limit) throw new AppError('RESPONSE_TOO_LARGE', 'The discovery response exceeds its byte limit.');
        chunks.push(item.value);
      }
      try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)); } catch { return parseError(); }
    } finally { void reader.cancel().catch(() => {}); try { reader.releaseLock(); } catch { /* Aborted body reads may still be draining. */ } }
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    for (const entry of [...this.waiting, ...(this.active ? [this.active] : [])]) this.interrupt(entry, new AppError('TRANSPORT_CLOSED', 'The supplementary discovery client has closed.'));
    await this.activeTask;
  }
}

async function withAbort<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw abortError(signal);
  return new Promise((resolve, reject) => {
    const abort = () => reject(abortError(signal));
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(operation).then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}
