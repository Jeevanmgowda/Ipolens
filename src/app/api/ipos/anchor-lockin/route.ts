import { logger } from '@/lib/logger.util';
import { NextResponse } from 'next/server';
import { DatabaseUnavailableError, isDatabaseConfigured } from '@/db';
import { getAnchorLockInSchedule } from '@/lib/services/anchor-lockin.service';

export const dynamic = 'force-dynamic';

/**
 * GET /api/ipos/anchor-lockin[?symbol=ABC]
 * Public, read-only: SEBI anchor lock-in dates and unlock sizes from the IPO store, with the
 * latest exchange price. Query input is validated; errors never expose internals.
 */
export async function GET(request: Request) {
  const raw = new URL(request.url).searchParams.get('symbol');
  let symbol: string | undefined;
  if (raw !== null && raw !== '') {
    symbol = raw.trim().toUpperCase();
    if (!/^[A-Z0-9&_.-]{1,32}$/.test(symbol)) {
      return NextResponse.json({ success: false, error: 'Invalid symbol.' }, { status: 400 });
    }
  }
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ success: false, error: 'IPO data is not available right now.' }, { status: 503 });
  }
  try {
    const { today, data } = await getAnchorLockInSchedule({ symbol });
    return NextResponse.json(
      { success: true, asOf: new Date().toISOString(), today, count: data.length, data },
      { headers: { 'Cache-Control': 'public, max-age=30, s-maxage=60, stale-while-revalidate=120' } }
    );
  } catch (error) {
    const unavailable = error instanceof DatabaseUnavailableError;
    logger.error('GET /api/ipos/anchor-lockin failed:', { err: error });
    return NextResponse.json(
      { success: false, error: unavailable ? 'IPO data is not available right now.' : 'Failed to load the anchor lock-in schedule.' },
      { status: unavailable ? 503 : 500 }
    );
  }
}
