import { isPostgresConfigured, pingDatabase } from '@/db';
import { getRedisClient, globalMemoryFallback } from '@/lib/redis';

/**
 * Readiness checks for /api/readyz. Each check runs a real round trip with a short timeout and
 * reports only a state and latency: no hostnames, versions or error text leave the server.
 *
 *  - database (required): Supabase Postgres answers `select 1`.
 *  - redis (optional): Upstash/Redis answers PING. The app falls back to in-memory caching, so a
 *    Redis failure makes the service "degraded", not unready.
 */

export type CheckState = 'up' | 'down' | 'not-configured' | 'fallback';

export interface CheckResult {
  state: CheckState;
  latencyMs?: number;
}

export interface Readiness {
  ready: boolean;
  status: 'ok' | 'degraded' | 'unavailable';
  checks: { database: CheckResult; redis: CheckResult };
}

export interface ReadinessDeps {
  pingDatabase: ((signal?: AbortSignal) => Promise<unknown>) | null;
  pingRedis: ((signal?: AbortSignal) => Promise<unknown>) | null | 'fallback';
  timeoutMs?: number;
}

async function timed(fn: (signal: AbortSignal) => Promise<unknown>, timeoutMs: number): Promise<CheckResult> {
  const started = Date.now();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(() => fn(controller.signal)),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('timeout'));
        }, timeoutMs);
      }),
    ]);
    return { state: 'up', latencyMs: Date.now() - started };
  } catch {
    return { state: 'down', latencyMs: Date.now() - started };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function checkReadiness(deps: ReadinessDeps): Promise<Readiness> {
  const timeoutMs = deps.timeoutMs ?? 3000;
  const [database, redis] = await Promise.all([
    deps.pingDatabase ? timed(deps.pingDatabase, timeoutMs) : Promise.resolve<CheckResult>({ state: 'not-configured' }),
    deps.pingRedis === 'fallback'
      ? Promise.resolve<CheckResult>({ state: 'fallback' })
      : deps.pingRedis
        ? timed(deps.pingRedis, timeoutMs)
        : Promise.resolve<CheckResult>({ state: 'not-configured' }),
  ]);
  const ready = database.state === 'up';
  const status = !ready ? 'unavailable' : redis.state === 'down' || redis.state === 'fallback' ? 'degraded' : 'ok';
  return { ready, status, checks: { database, redis } };
}

/** Real dependencies for the running app. */
export function liveReadinessDeps(): ReadinessDeps {
  const redisConfigured = Boolean(process.env.UPSTASH_REDIS_URL || process.env.REDIS_URL);
  let pingRedis: ReadinessDeps['pingRedis'] = null;
  if (redisConfigured) {
    const client = getRedisClient();
    // The client is replaced by the in-memory fallback while Redis is unreachable (circuit open).
    // The client is created with lazyConnect and no offline queue, so it must be connected before a
    // command; otherwise PING fails instantly even when Redis is fine.
    pingRedis =
      client === globalMemoryFallback
        ? 'fallback'
        : async () => {
            if (client.status === 'wait') await client.connect();
            return client.ping();
          };
  }
  return {
    pingDatabase: isPostgresConfigured ? (signal) => pingDatabase(signal) : null,
    pingRedis,
  };
}
