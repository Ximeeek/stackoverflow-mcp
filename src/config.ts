import path from 'node:path';
import { AppError } from './errors.js';
import { validateSolverURL } from './urls.js';

export interface Config {
  transport: 'auto' | 'http' | 'solver';
  solverURL: string;
  solverAutoStart: boolean;
  timeoutMs: number;
  operationTimeoutMs: number;
  dataDir: string;
  requestIntervalMs: number;
  cacheTtlMs: number;
  maxResponseBytes: number;
  maxCacheEntries: number;
  maxCacheBytes: number;
  userAgent: string;
}

export function createConfig(env: NodeJS.ProcessEnv = process.env): Config {
  function integer(key: string, fallback: number, min: number, max: number): number {
    const raw = env[key]?.trim(); if (!raw) return fallback;
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min || n > max) throw new AppError('INVALID_CONFIG', `${key} must be an integer between ${min} and ${max}.`);
    return n;
  }
  function boolean(key: string, fallback: boolean): boolean {
    const raw = env[key]?.trim(); if (!raw) return fallback;
    if (raw !== 'true' && raw !== 'false') throw new AppError('INVALID_CONFIG', `${key} must be true or false.`);
    return raw === 'true';
  }
  const transport = env.STACKOVERFLOW_TRANSPORT?.trim() || 'auto';
  if (!['auto', 'http', 'solver'].includes(transport)) throw new AppError('INVALID_CONFIG', 'STACKOVERFLOW_TRANSPORT must be auto, http or solver.');
  const dataDir = path.resolve(env.STACKOVERFLOW_DATA_DIR?.trim() || path.join(process.cwd(), '.state'));
  if (path.parse(dataDir).root === dataDir || /[\u0000-\u001f\u007f]/.test(dataDir)) throw new AppError('INVALID_CONFIG', 'STACKOVERFLOW_DATA_DIR must identify a dedicated local directory.');
  const userAgent = env.STACKOVERFLOW_USER_AGENT?.trim() || 'stackoverflow-mcp/1.0.0 (public read-only research)';
  if (userAgent.length > 256 || /[\u0000-\u001f\u007f]/.test(userAgent)) throw new AppError('INVALID_CONFIG', 'STACKOVERFLOW_USER_AGENT is invalid.');
  return {
    transport: transport as Config['transport'], solverURL: validateSolverURL(env.STACKOVERFLOW_SOLVER_URL?.trim() || 'http://127.0.0.1:8191/v1'),
    solverAutoStart: boolean('STACKOVERFLOW_SOLVER_AUTO_START', process.platform === 'win32'),
    timeoutMs: integer('STACKOVERFLOW_TIMEOUT_MS', 20_000, 1000, 120_000),
    operationTimeoutMs: integer('STACKOVERFLOW_OPERATION_TIMEOUT_MS', 120_000, 1000, 300_000),
    dataDir, requestIntervalMs: integer('STACKOVERFLOW_REQUEST_INTERVAL_MS', 1000, 0, 60_000),
    cacheTtlMs: integer('STACKOVERFLOW_CACHE_TTL_MS', 60_000, 0, 300_000),
    maxResponseBytes: integer('STACKOVERFLOW_MAX_RESPONSE_BYTES', 4 * 1024 * 1024, 1024, 16 * 1024 * 1024),
    maxCacheEntries: integer('STACKOVERFLOW_MAX_CACHE_ENTRIES', 64, 0, 256),
    maxCacheBytes: integer('STACKOVERFLOW_MAX_CACHE_BYTES', 16 * 1024 * 1024, 0, 16 * 1024 * 1024), userAgent,
  };
}
