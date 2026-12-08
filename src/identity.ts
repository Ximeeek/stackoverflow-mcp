import { AppError } from './errors.js';
import type { HtmlDocument } from './transport.js';

type Data = Record<string, unknown>;
const object = (value: unknown): Data => value && typeof value === 'object' ? value as Data : {};
const path = (value: string) => decodeURIComponent(new URL(value).pathname).replace(/\/$/, '') || '/';

/** Diagnostics contain validated public routes and bounded metadata, never HTML. */
export function sourceDiagnostic(document: HtmlDocument): Data {
  return { requestedUrl: document.requestedUrl, sourceUrl: document.sourceUrl,
    fetchedAt: document.fetchedAt, transport: document.transport, httpStatus: document.httpStatus,
    httpStatusSource: document.httpStatusSource,
    ...(document.helperReportedHttpStatus === undefined ? {} : { helperReportedHttpStatus: document.helperReportedHttpStatus }) };
}

/** Compare the final route with independent identities exposed by native markup. */
export function verifySourceIdentity(document: HtmlDocument,
  kind: 'question' | 'answer' | 'comments' | 'revisions' | 'revision' | 'timeline' | 'user' | 'user_posts' | 'feed' | 'linked',
  expected: number | string, parsed: unknown): void {
  const data = object(parsed);
  const finalPath = path(document.sourceUrl);
  const fail = () => {
    throw new AppError('SOURCE_MISMATCH', 'The returned public source does not match the requested identity.',
      { ...sourceDiagnostic(document), requestedIdentity: expected, surface: kind });
  };
  const equal = (actual: unknown) => String(actual).toLowerCase() === String(expected).toLowerCase();
  const postIds = Array.isArray(data.sourcePostIds) ? data.sourcePostIds : [];
  if (kind === 'question') {
    const finalId = finalPath.match(/^\/(?:questions|q)\/(\d+)(?:\/|$)/)?.[1];
    if (!equal(finalId) || !equal(object(data.question).id) || data.canonicalConflict) fail();
  } else if (kind === 'answer') {
    if (data.canonicalConflict) fail();
    const answerRoute = finalPath.match(/^\/a\/(\d+)(?:\/\d+)?$/);
    if (answerRoute) {
      if (!equal(answerRoute[1])) fail();
    } else {
      const questionRoute = finalPath.match(/^\/(?:questions|q)\/(\d+)(?:\/[^/]+)?(?:\/(\d+))?$/);
      if (!questionRoute || String(object(data.question).id) !== questionRoute[1]
        || questionRoute[2] && !equal(questionRoute[2])) fail();
    }
  } else if (kind === 'comments' || kind === 'revisions' || kind === 'timeline') {
    const finalId = finalPath.match(new RegExp(`^/posts/(\\d+)/${kind}$`))?.[1];
    if (!equal(finalId) || data.postId != null && !equal(data.postId) || postIds.some(id => !equal(id))) fail();
  } else if (kind === 'revision') {
    const finalId = finalPath.match(/^\/revisions\/([0-9a-f-]{36})\/view-source$/i)?.[1];
    if (!equal(finalId) || !equal(data.revisionId)) fail();
  } else if (kind === 'user' || kind === 'user_posts') {
    const route = finalPath.match(/^\/users\/([^/]+)(?:\/[^/]+)?$/);
    if (!route) fail();
    const numericRouteId = /^\d+$/.test(route![1]!) ? Number(route![1]) : null;
    const parsedId = data.userId ?? data.id;
    // Vanity routes require a numeric identity in the actual profile header.
    if (numericRouteId !== null && !equal(numericRouteId) || parsedId != null && !equal(parsedId)
      || numericRouteId === null && parsedId == null) fail();
  } else if (kind === 'linked') {
    if (!equal(finalPath.match(/^\/questions\/linked\/(\d+)$/)?.[1])) fail();
  } else {
    const requestedPath = path(new URL(String(expected), 'https://stackoverflow.com').href);
    if (finalPath !== requestedPath) fail();
    for (const identifier of [data.feedId, data.feedSelfUrl]) {
      if (identifier != null && path(String(identifier)) !== requestedPath) fail();
    }
    const questionId = requestedPath.match(/^\/feeds\/question\/(\d+)$/)?.[1];
    if (questionId && Array.isArray(data.items) && data.items.some(item => String(object(item).questionId) !== questionId)) fail();
  }
}
