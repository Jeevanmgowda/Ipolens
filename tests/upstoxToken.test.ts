import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  decodeTokenExpiry,
  getUpstoxMarketToken,
  getUpstoxUserToken,
  invalidateDailyToken,
  isUsableToken,
  resetUpstoxTokenCacheForTesting,
  saveDailyToken,
} from '@/lib/upstox/token';
import { getRedisClient } from '@/lib/redis';
import { providerTokensTable } from '@/db/schema';
import { createTestDatabase } from './helpers/testDb';
import { makeJwt } from './helpers/upstoxJwt';

const REDIS_KEY = 'ipolens:upstox:access_token';
const saved = { analytics: process.env.UPSTOX_ANALYTICS_TOKEN, access: process.env.UPSTOX_ACCESS_TOKEN };

async function clearAll() {
  resetUpstoxTokenCacheForTesting();
  await invalidateDailyToken();
  resetUpstoxTokenCacheForTesting();
  delete process.env.UPSTOX_ANALYTICS_TOKEN;
  delete process.env.UPSTOX_ACCESS_TOKEN;
}

describe('Upstox token helpers', () => {
  it('rejects empty, short and placeholder tokens', () => {
    expect(isUsableToken('')).toBe(false);
    expect(isUsableToken(undefined)).toBe(false);
    expect(isUsableToken('too_short')).toBe(false);
    expect(isUsableToken('your_upstox_access_token_here_123')).toBe(false);
    expect(isUsableToken('YOUR_ACCESS_TOKEN_PLACEHOLDER_VALUE')).toBe(false);
    expect(isUsableToken(makeJwt(3600))).toBe(true);
  });

  it('decodes JWT expiry and ignores opaque tokens', () => {
    const exp = decodeTokenExpiry(makeJwt(3600));
    expect(exp).toBeInstanceOf(Date);
    expect(Math.abs(exp!.getTime() - (Date.now() + 3600_000))).toBeLessThan(5000);
    expect(decodeTokenExpiry('opaque-token-without-dots-1234567890')).toBeUndefined();
  });
});

describe('Upstox token resolution (no database)', () => {
  beforeEach(clearAll);
  afterEach(async () => {
    await clearAll();
    if (saved.analytics !== undefined) process.env.UPSTOX_ANALYTICS_TOKEN = saved.analytics;
    if (saved.access !== undefined) process.env.UPSTOX_ACCESS_TOKEN = saved.access;
  });

  it('returns none when nothing is configured', async () => {
    const r = await getUpstoxMarketToken();
    expect(r).toMatchObject({ token: '', kind: 'none', source: 'none' });
  });

  it('prefers the Analytics Token for market data, but not for user-scoped calls', async () => {
    const analytics = makeJwt(365 * 86400, 'ANALYTICS');
    const daily = makeJwt(3600, 'DAILY');
    process.env.UPSTOX_ANALYTICS_TOKEN = analytics;
    process.env.UPSTOX_ACCESS_TOKEN = daily;

    expect(await getUpstoxMarketToken()).toMatchObject({ token: analytics, kind: 'analytics', source: 'env:analytics' });
    expect(await getUpstoxUserToken()).toMatchObject({ token: daily, kind: 'daily', source: 'env:access' });
  });

  it('accepts an opaque (non-JWT) Analytics Token', async () => {
    process.env.UPSTOX_ANALYTICS_TOKEN = 'opaque_analytics_token_abcdefghijklmnop';
    expect((await getUpstoxMarketToken()).kind).toBe('analytics');
  });

  it('skips an expired daily token', async () => {
    process.env.UPSTOX_ACCESS_TOKEN = makeJwt(-60);
    expect((await getUpstoxMarketToken()).kind).toBe('none');
  });

  it('prefers a saved (Redis) daily token over UPSTOX_ACCESS_TOKEN', async () => {
    const envToken = makeJwt(3600, 'ENV');
    const savedToken = makeJwt(7200, 'SAVED');
    process.env.UPSTOX_ACCESS_TOKEN = envToken;
    await saveDailyToken(savedToken);
    resetUpstoxTokenCacheForTesting(); // force the Redis read path

    const r = await getUpstoxMarketToken();
    expect(r.token).toBe(savedToken);
    expect(r.source).toBe('redis');
  });

  it('skips a rejected token after invalidation, until a new one is saved', async () => {
    const stale = makeJwt(3600, 'STALE');
    process.env.UPSTOX_ACCESS_TOKEN = stale;
    await invalidateDailyToken(stale);
    expect((await getUpstoxMarketToken()).kind).toBe('none');

    const fresh = makeJwt(3600, 'FRESH');
    await saveDailyToken(fresh);
    expect((await getUpstoxMarketToken()).token).toBe(fresh);
  });

  it('stores the daily token in Redis with an expiry-bound TTL', async () => {
    const token = makeJwt(3600);
    const result = await saveDailyToken(token);
    expect(result.redis).toBe(true);
    const raw = await getRedisClient().get(REDIS_KEY);
    expect(JSON.parse(raw!).token).toBe(token);
  });
});

describe('Upstox token persistence (PGlite)', () => {
  let close: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDatabase>>['db'];

  beforeEach(async () => {
    await clearAll();
    ({ db, close } = await createTestDatabase());
  });
  afterEach(async () => {
    await close();
    await clearAll();
  });

  it('upserts provider_tokens and reads it back when the cache is empty', async () => {
    const first = makeJwt(3600, 'ONE');
    const second = makeJwt(7200, 'TWO');
    expect((await saveDailyToken(first)).database).toBe(true);
    expect((await saveDailyToken(second)).database).toBe(true);

    const rows = await db.select().from(providerTokensTable);
    expect(rows).toHaveLength(1);
    expect(rows[0].accessToken).toBe(second);
    expect(rows[0].expiresAt).toBeInstanceOf(Date);

    // Drop memory + Redis copies: resolution must fall through to Postgres.
    resetUpstoxTokenCacheForTesting();
    await getRedisClient().set(REDIS_KEY, '', 'PX', 1);
    const r = await getUpstoxUserToken();
    expect(r).toMatchObject({ token: second, source: 'database', kind: 'daily' });
  });

  it('ignores an expired token stored in the database', async () => {
    await db.insert(providerTokensTable).values({
      provider: 'upstox',
      accessToken: makeJwt(-120),
      expiresAt: new Date(Date.now() - 120_000),
    });
    expect((await getUpstoxUserToken()).kind).toBe('none');
  });
});
