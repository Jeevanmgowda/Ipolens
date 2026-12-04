import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { upstoxFetch, UpstoxTokenUnavailableError } from '@/lib/upstox/client';
import { invalidateDailyToken, resetUpstoxTokenCacheForTesting, saveDailyToken } from '@/lib/upstox/token';
import { makeJwt } from './helpers/upstoxJwt';
import { UpstoxIpoService } from '@/lib/services/upstox-ipo.service';

const saved = { analytics: process.env.UPSTOX_ANALYTICS_TOKEN, access: process.env.UPSTOX_ACCESS_TOKEN };

function authOf(call: unknown[]): string | null {
  const init = call[1] as RequestInit;
  return new Headers(init.headers).get('Authorization');
}

describe('upstoxFetch', () => {
  beforeEach(async () => {
    resetUpstoxTokenCacheForTesting();
    await invalidateDailyToken();
    resetUpstoxTokenCacheForTesting();
    delete process.env.UPSTOX_ANALYTICS_TOKEN;
    delete process.env.UPSTOX_ACCESS_TOKEN;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    if (saved.analytics !== undefined) process.env.UPSTOX_ANALYTICS_TOKEN = saved.analytics;
    else delete process.env.UPSTOX_ANALYTICS_TOKEN;
    if (saved.access !== undefined) process.env.UPSTOX_ACCESS_TOKEN = saved.access;
    else delete process.env.UPSTOX_ACCESS_TOKEN;
  });

  it('throws UpstoxTokenUnavailableError when no token exists (callers fall back)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(upstoxFetch('/v2/market-quote/quotes')).rejects.toBeInstanceOf(UpstoxTokenUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the Analytics Token with Accept header and a full URL', async () => {
    const analytics = makeJwt(365 * 86400, 'ANALYTICS');
    process.env.UPSTOX_ANALYTICS_TOKEN = analytics;
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await upstoxFetch('/v2/market-quote/quotes?instrument_key=X');
    expect(res.status).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.upstox.com/v2/market-quote/quotes?instrument_key=X');
    expect(authOf(fetchMock.mock.calls[0])).toBe(`Bearer ${analytics}`);
    expect(new Headers((fetchMock.mock.calls[0][1] as RequestInit).headers).get('Accept')).toBe('application/json');
  });

  it('on 401 drops a stale daily token and retries once with the newer saved token', async () => {
    const stale = makeJwt(3600, 'STALE');
    const fresh = makeJwt(7200, 'FRESH');
    process.env.UPSTOX_ACCESS_TOKEN = stale;

    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      const auth = new Headers(init.headers).get('Authorization');
      if (auth === `Bearer ${stale}`) {
        // Simulate a fresh login landing in the shared store while the old token is in use.
        await saveDailyToken(fresh);
        return new Response('{"status":"error"}', { status: 401 });
      }
      return new Response('{"status":"success"}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await upstoxFetch('/v2/market-quote/quotes');
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(authOf(fetchMock.mock.calls[1])).toBe(`Bearer ${fresh}`);
  });

  it('returns the 401 (readable) when no newer token exists', async () => {
    process.env.UPSTOX_ACCESS_TOKEN = makeJwt(3600);
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"errors":[{"message":"Invalid token"}]}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await upstoxFetch('/v2/user/profile', { scope: 'user' });
    expect(res.status).toBe(401);
    expect((await res.json()).errors[0].message).toBe('Invalid token');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps using the token for market data after a 401 from a user-scoped endpoint', async () => {
    const token = makeJwt(365 * 86400);
    process.env.UPSTOX_ACCESS_TOKEN = token;
    // Extended tokens: /user/profile is refused, market quotes work.
    const fetchMock = vi.fn().mockImplementation(async (url: string) =>
      String(url).includes('/user/profile') ? new Response('{}', { status: 401 }) : new Response('{}', { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    expect((await upstoxFetch('/v2/user/profile', { scope: 'user' })).status).toBe(401);
    const quote = await upstoxFetch('/v2/market-quote/quotes');
    expect(quote.status).toBe(200);
    expect(authOf(fetchMock.mock.calls[1])).toBe(`Bearer ${token}`);
  });

  it('does not re-resolve after a 401 on the Analytics Token', async () => {
    process.env.UPSTOX_ANALYTICS_TOKEN = makeJwt(365 * 86400);
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await upstoxFetch('/v2/market-quote/quotes');
    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('backs off on 429 honouring Retry-After, then succeeds', async () => {
    process.env.UPSTOX_ANALYTICS_TOKEN = makeJwt(365 * 86400);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'Retry-After': '0' } }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await upstoxFetch('/v2/market-quote/quotes');
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stops retrying after maxRetries and returns the last 5xx', async () => {
    process.env.UPSTOX_ANALYTICS_TOKEN = makeJwt(365 * 86400);
    const fetchMock = vi.fn().mockImplementation(async () => new Response('{}', { status: 503, headers: { 'Retry-After': '0' } }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await upstoxFetch('/v2/market-quote/quotes', { maxRetries: 2 });
    expect(res.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('uses tokenOverride verbatim without resolving', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const override = makeJwt(3600, 'OVERRIDE');

    await upstoxFetch('https://api.upstox.com/v2/user/profile', { tokenOverride: override });
    expect(authOf(fetchMock.mock.calls[0])).toBe(`Bearer ${override}`);
  });

  it('calls the Upstox IPO list API with the Analytics Token (no daily login needed)', async () => {
    const analytics = makeJwt(365 * 86400, 'ANALYTICS');
    process.env.UPSTOX_ANALYTICS_TOKEN = analytics;
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"status":"success","data":[]}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await UpstoxIpoService.fetchLiveFromUpstox('open');
    const ipoCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('/v2/ipos'));
    expect(ipoCall).toBeDefined();
    expect(authOf(ipoCall!)).toBe(`Bearer ${analytics}`);
  });
});
