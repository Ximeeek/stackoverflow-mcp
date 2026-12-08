import { AppError } from './errors.js';

const QUERY_KEYS = new Set(['q', 'tab', 'sort', 'order', 'page', 'pagesize', 'filter', 'searchon', 'tagged', 'tags', 'days', 'answertab', 'noredirect', 'includedeleted', 'includedeletedcomments', 'difftype', 'full', '_']);
const PUBLIC_ROUTES = [
  /^\/$/,
  /^\/search\/?$/,
  /^\/questions\/?$/,
  /^\/questions\/(?:tagged\/[a-zA-Z0-9_.%+~!*()-]+|(?:linked|related)\/\d+)(?:\/)?$/,
  /^\/questions\/\d+(?:\/[a-zA-Z0-9_.%+~!()-]+)?(?:\/\d+)?\/?$/,
  /^\/(?:q|a)\/\d+(?:\/\d+)?\/?$/,
  /^\/posts\/\d+\/(?:comments|revisions|timeline)\/?$/,
  /^\/revisions\/(?:\d+|[a-fA-F0-9-]{36})(?:\/[a-fA-F0-9-]{36}(?:\/diff)?)?\/?$/,
  /^\/revisions\/[a-fA-F0-9-]{36}\/view-source\/?$/,
  /^\/tags\/?$/,
  /^\/tags\/[a-zA-Z0-9_.%+~!*()-]+\/(?:info|synonyms|topusers)\/?$/,
  /^\/users\/?$/,
  /^\/users\/(?:\d+(?:\/[a-zA-Z0-9_.%+~!()-]+)?|[a-zA-Z][a-zA-Z0-9_.%+~!()-]*)\/?$/,
  /^\/feeds\/?$/,
  /^\/feeds\/(?:question\/\d+|tag\/[a-zA-Z0-9_.%+~!*()-]+|user\/\d+)\/?$/,
];

/** The only externally fetched origin is Stack Overflow, on public read routes. */
export function safeURL(input: string, base = 'https://stackoverflow.com'): string {
  if (!input || /[\u0000-\u0020\u007f\\]/.test(input)) throw new AppError('INVALID_URL', 'Expected a public Stack Overflow read URL.');
  let url: URL;
  try { url = new URL(input, base); } catch { throw new AppError('INVALID_URL', 'Expected a public Stack Overflow read URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || !['stackoverflow.com', 'www.stackoverflow.com'].includes(url.hostname) || url.username || url.password || (url.port && url.port !== '443')) {
    throw new AppError('INVALID_URL', 'Only public Stack Overflow read URLs are supported.');
  }
  if (!PUBLIC_ROUTES.some(route => route.test(url.pathname)) || /%(?:2f|5c|00|0a|0d)/i.test(url.pathname)) throw new AppError('INVALID_URL', 'This Stack Overflow route is not a supported public read.');
  let decodedPath: string;
  try { decodedPath = decodeURIComponent(url.pathname); } catch { throw new AppError('INVALID_URL', 'The Stack Overflow read URL contains invalid encoding.'); }
  if (/(?:^|\/)(?:login|logout|signup|register|authenticate|edit|delete|vote|flag|close|reopen|protect|unprotect|settings|preferences|admin|ask)(?:\/|$)/i.test(decodedPath)) throw new AppError('INVALID_URL', 'Account and modification routes are not supported.');
  for (const [key, value] of url.searchParams) {
    if (!QUERY_KEYS.has(key.toLowerCase()) || value.length > 2000 || /[\u0000-\u001f\u007f]/.test(value)) throw new AppError('INVALID_URL', 'This Stack Overflow query contains an unsupported parameter.');
  }
  if (url.href.length > 4096) throw new AppError('INVALID_URL', 'The Stack Overflow read URL is too long.');
  url.protocol = 'https:'; url.hostname = 'stackoverflow.com'; url.port = ''; url.hash = '';
  return url.href;
}

export function validateSolverURL(value: string): string {
  const match = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})(?:\/v1|\/)?$/.exec(value);
  if (!match || Number(match[2]) > 65535) throw new AppError('INVALID_CONFIG', 'STACKOVERFLOW_SOLVER_URL must be an HTTP loopback endpoint with an explicit valid port.');
  return `http://${match[1]}:${Number(match[2])}/v1`;
}
