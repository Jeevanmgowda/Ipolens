import { logger } from '@/lib/logger.util';
import { NextResponse } from 'next/server';
import { requireAdminInProduction } from '@/lib/security/adminGuard';
import { getUpstoxMarketToken, getUpstoxUserToken } from '@/lib/upstox/token';
import { upstoxFetch } from '@/lib/upstox/client';

export const dynamic = 'force-dynamic';

/** Reliance on NSE: a liquid instrument used only to prove an Analytics Token can read quotes. */
const PROBE_INSTRUMENT = 'NSE_EQ|INE002A01018';

export async function GET(request: Request) {
  const denied = await requireAdminInProduction(request);
  if (denied) return denied;

  const clientId = process.env.UPSTOX_CLIENT_ID || process.env.UPSTOX_API_KEY || '';
  const clientSecret = process.env.UPSTOX_CLIENT_SECRET || process.env.UPSTOX_API_SECRET || '';
  const isProd = process.env.NODE_ENV === 'production';

  const market = await getUpstoxMarketToken();
  const userToken = await getUpstoxUserToken();

  const base = {
    configured: Boolean(clientId && clientSecret) || market.kind === 'analytics',
    hasToken: Boolean(market.token),
    tokenKind: market.kind,
    tokenSource: market.source,
    expiresAt: market.expiresAt?.toISOString() ?? null,
    dailyTokenAvailable: Boolean(userToken.token),
    dailyTokenExpiresAt: userToken.expiresAt?.toISOString() ?? null,
    authUrl: '/api/auth/upstox',
  };

  if (!market.token) {
    return NextResponse.json({
      ...base,
      valid: false,
      message: clientId
        ? 'No Upstox token. Set UPSTOX_ANALYTICS_TOKEN for market data, or log in to generate a daily token.'
        : 'Upstox Client ID / Secret missing and no UPSTOX_ANALYTICS_TOKEN set.',
    });
  }

  try {
    if (market.kind === 'analytics') {
      // Analytics Tokens are read-only: /user/profile returns 403 by design, so probe a quote.
      const res = await upstoxFetch(
        `/v2/market-quote/quotes?instrument_key=${encodeURIComponent(PROBE_INSTRUMENT)}`,
        { timeoutMs: 4000, maxRetries: 0 }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        return NextResponse.json({
          ...base,
          valid: false,
          status: res.status,
          error: err.errors?.[0]?.message || 'Upstox rejected the Analytics Token.',
          message: 'UPSTOX_ANALYTICS_TOKEN was rejected. Regenerate it in the Upstox developer portal.',
        });
      }
      return NextResponse.json({
        ...base,
        valid: true,
        user: 'Upstox Analytics Token (read-only)',
        broker: 'Upstox Developer v2/v3',
        message: 'Live market data active via the long-lived Analytics Token.',
      });
    }

    const res = await upstoxFetch('/v2/user/profile', { scope: 'user', timeoutMs: 4000, maxRetries: 0 });
    if (res.status === 401 || res.status === 403) {
      // Extended (long-lived) tokens cannot read the profile but do serve market data: probe a quote.
      const quote = await upstoxFetch(`/v2/market-quote/quotes?instrument_key=${encodeURIComponent(PROBE_INSTRUMENT)}`, {
        timeoutMs: 4000,
        maxRetries: 0,
      });
      if (quote.ok) {
        return NextResponse.json({
          ...base,
          valid: true,
          user: 'Upstox token (market data only)',
          broker: 'Upstox Developer v2/v3',
          message: 'Live market data active. This token cannot read the account profile.',
        });
      }
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return NextResponse.json({
        ...base,
        valid: false,
        status: res.status,
        error: err.errors?.[0]?.message || 'Upstox token is expired or unauthorized.',
        message: 'Your daily Upstox token has expired (Upstox tokens expire daily). Click to refresh.',
      });
    }

    const data = await res.json();
    return NextResponse.json({
      ...base,
      valid: true,
      user: data.data?.user_name || data.data?.user_id || 'Upstox Trader',
      userId: data.data?.user_id,
      broker: 'Upstox Developer v2/v3',
      message: 'Active Live Upstox Session connected.',
    });
  } catch (error) {
    logger.error('[API] /api/auth/upstox/status:', { err: error });
    return NextResponse.json({
      ...base,
      valid: false,
      error: isProd ? 'Upstox verification request failed.' : String((error as Error)?.message || error),
      message: 'Failed to verify Upstox token connection.',
    });
  }
}
