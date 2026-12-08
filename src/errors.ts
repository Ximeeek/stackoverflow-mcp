export class AppError extends Error {
  constructor(readonly code: string, message: string, readonly details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'AppError';
  }
}

export const SourceError = AppError;

/** Source bodies and browser/helper errors must never become protocol diagnostics. */
export function errorPayload(error: unknown): { code: string; message: string; details?: Record<string, unknown> } {
  if (error instanceof AppError) return { code: error.code, message: error.message, ...(Object.keys(error.details).length ? { details: error.details } : {}) };
  if (error instanceof Error && error.name === 'SourceParseError' && 'code' in error && error.code === 'PARSE_ERROR') return { code: 'PARSE_ERROR', message: 'The source HTML did not contain the expected structure.' };
  return { code: 'INTERNAL_ERROR', message: 'The operation could not be completed.' };
}

export function abortError(signal: AbortSignal): AppError {
  if (signal.reason instanceof AppError) return signal.reason;
  if (signal.reason?.name === 'TimeoutError') return new AppError('TIMEOUT', 'The network operation exceeded its deadline.');
  return new AppError('CANCELLED', 'The operation was cancelled.');
}
