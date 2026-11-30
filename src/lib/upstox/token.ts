import { eq } from 'drizzle-orm';
import { getDb, isDatabaseConfigured } from '@/db';
import { providerTokensTable } from '@/db/schema';
import { getRedisClient } from '@/lib/redis';

/**
 * Single source of truth for Upstox credentials.
 *
 * Two kinds of token exist:
 *  - `analytics`: the read-only Upstox Analytics Token (valid ~1 year). Covers market quotes,
 *    historical candles and the V3 market-data WebSocket feed, so live market data never
 *    depends on a daily login. Set it as UPSTOX_ANALYTICS_TOKEN.
 *  - `daily`: the OAuth access token from the browser / CLI login. Expires ~3:30 AM IST the
 *    next day. Persisted in Redis + Postgres (provider_tokens) so it survives restarts and
 *    works on serverless hosts where .env.local cannot be rewritten.
 */

export type UpstoxTokenKind = 'analytics' | 'daily' | 'none';
export type UpstoxTokenSource = 'env:analytics' | 'memory' | 'redis' | 'database' | 'env:access' | 'none';

export interface ResolvedUpstoxToken {
  token: string;
  kind: UpstoxTokenKind;
  source: UpstoxTokenSource;
  expiresAt?: Date;
}

const PROVIDER = 'upstox';
const REDIS_KEY = 'ipolens:upstox:access_token';
const MEMORY_TTL_MS = 60_000;
/** Treat a daily token as expired this long before its real expiry. */
const EXPIRY_SKEW_MS = 60_000;

const NONE: ResolvedUpstoxToken = { token: '', kind: 'none', source: 'none' };

let memoryCache: { token: string; expiresAt?: Date; cachedUntil: number } | null = null;
/** Daily tokens Upstox has rejected (401) in this process; skipped until a new token is saved. */
const rejectedTokens = new Set<string>();

/** Rejects empty, truncated and placeholder values such as `your_access_token`. */
export function isUsableToken(token: string | null | undefined): token is string {
  if (!token) return false;
  const t = token.trim();
  if (t.length < 20) return false;
  if (/your_/i.test(t)) return false;
  return true;
}

/** Reads the `exp` claim of a JWT. Returns undefined for opaque tokens. */
export function decodeTokenExpiry(token: string): Date | undefined {
  const parts = token.trim().split('.');
  if (parts.length !== 3) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return typeof payload?.exp === 'number' ? new Date(payload.exp * 1000) : undefined;
  } catch {
    return undefined;
  }
}

function isExpired(expiresAt: Date | undefined, now = Date.now()): boolean {
  return Boolean(expiresAt && expiresAt.getTime() - EXPIRY_SKEW_MS <= now);
}

function daily(token: string, source: UpstoxTokenSource, expiresAt?: Date): ResolvedUpstoxToken | null {
  if (!isUsableToken(token)) return null;
  if (rejectedTokens.has(token.trim())) return null;
  const exp = expiresAt ?? decodeTokenExpiry(token);
  if (isExpired(exp)) return null;
  return { token: token.trim(), kind: 'daily', source, expiresAt: exp };
}

async function readRedis(): Promise<ResolvedUpstoxToken | null> {
  try {
    const raw = await getRedisClient().get(REDIS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { token?: string; expiresAt?: string };
    return daily(parsed.token || '', 'redis', parsed.expiresAt ? new Date(parsed.expiresAt) : undefined);
  } catch {
    return null;
  }
}

async function readDatabase(): Promise<ResolvedUpstoxToken | null> {
  if (!isDatabaseConfigured()) return null;
  try {
    const rows = await getDb()
      .select()
      .from(providerTokensTable)
      .where(eq(providerTokensTable.provider, PROVIDER))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return daily(row.accessToken, 'database', row.expiresAt ?? undefined);
  } catch {
    return null;
  }
}

function remember(resolved: ResolvedUpstoxToken): void {
  memoryCache = { token: resolved.token, expiresAt: resolved.expiresAt, cachedUntil: Date.now() + MEMORY_TTL_MS };
}

/**
 * Daily OAuth token only (memory → Redis → Postgres → UPSTOX_ACCESS_TOKEN).
 * Use for user-scoped endpoints such as /user/profile.
 */
export async function getUpstoxUserToken(): Promise<ResolvedUpstoxToken> {
  if (memoryCache && memoryCache.cachedUntil > Date.now()) {
    const cached = daily(memoryCache.token, 'memory', memoryCache.expiresAt);
    if (cached) return cached;
  }
  memoryCache = null;

  const fromRedis = await readRedis();
  if (fromRedis) {
    remember(fromRedis);
    return fromRedis;
  }

  const fromDb = await readDatabase();
  if (fromDb) {
    remember(fromDb);
    // Re-warm Redis so other instances skip the DB read.
    await writeRedis(fromDb.token, fromDb.expiresAt);
    return fromDb;
  }

  const fromEnv = daily(process.env.UPSTOX_ACCESS_TOKEN || '', 'env:access');
  if (fromEnv) return fromEnv;

  return NONE;
}

/**
 * Token for market data (quotes, candles, WebSocket feed).
 * Prefers the long-lived Analytics Token, then falls back to the daily token chain.
 */
export async function getUpstoxMarketToken(): Promise<ResolvedUpstoxToken> {
  const analytics = process.env.UPSTOX_ANALYTICS_TOKEN;
  if (isUsableToken(analytics)) {
    const exp = decodeTokenExpiry(analytics);
    if (!isExpired(exp)) {
      return { token: analytics.trim(), kind: 'analytics', source: 'env:analytics', expiresAt: exp };
    }
  }
  return getUpstoxUserToken();
}

async function writeRedis(token: string, expiresAt?: Date): Promise<boolean> {
  try {
    const ttlSec = expiresAt
      ? Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000))
      : 20 * 60 * 60;
    await getRedisClient().set(
      REDIS_KEY,
      JSON.stringify({ token, expiresAt: expiresAt?.toISOString() }),
      'EX',
      ttlSec
    );
    return true;
  } catch {
    // Memory / DB still hold the token.
    return false;
  }
}

/**
 * Persists a freshly issued daily token to Redis and Postgres. Best-effort: never throws.
 * Returns where it was stored so callers can report it.
 */
export async function saveDailyToken(
  token: string,
  expiresAt?: Date
): Promise<{ redis: boolean; database: boolean }> {
  if (!isUsableToken(token)) return { redis: false, database: false };
  const exp = expiresAt ?? decodeTokenExpiry(token);
  const clean = token.trim();

  rejectedTokens.delete(clean);
  memoryCache = { token: clean, expiresAt: exp, cachedUntil: Date.now() + MEMORY_TTL_MS };

  const redisOk = await writeRedis(clean, exp);

  let dbOk = false;
  if (isDatabaseConfigured()) {
    try {
      const now = new Date();
      await getDb()
        .insert(providerTokensTable)
        .values({ provider: PROVIDER, accessToken: clean, expiresAt: exp ?? null, updatedAt: now })
        .onConflictDoUpdate({
          target: providerTokensTable.provider,
          set: { accessToken: clean, expiresAt: exp ?? null, updatedAt: now },
        });
      dbOk = true;
    } catch (err) {
      console.warn('[UpstoxToken] Could not persist token to provider_tokens:', (err as Error)?.message || err);
    }
  }

  return { redis: redisOk, database: dbOk };
}

/**
 * Drops cached copies of the daily token after Upstox rejected it (HTTP 401).
 * The token is remembered as rejected so the DB / env copy is skipped too; the DB row is kept
 * because a newer login may already have replaced it, and the next resolve re-reads it.
 */
export async function invalidateDailyToken(rejected?: string): Promise<void> {
  if (rejected) {
    if (rejectedTokens.size > 50) rejectedTokens.clear();
    rejectedTokens.add(rejected.trim());
  }
  if (!rejected || memoryCache?.token === rejected) memoryCache = null;
  try {
    const raw = await getRedisClient().get(REDIS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { token?: string };
      if (!rejected || parsed.token === rejected) {
        await getRedisClient().set(REDIS_KEY, '', 'PX', 1);
      }
    }
  } catch {
    // ignore
  }
}

/** Test-only: clear the in-process cache. */
export function resetUpstoxTokenCacheForTesting(): void {
  memoryCache = null;
  rejectedTokens.clear();
}
