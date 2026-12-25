import { NextResponse } from 'next/server';
import { DbRepositoryService } from '@/lib/services/db-repository.service';
import { getWatchlistDetails } from '@/lib/services/watchlist-details.service';
import { WatchlistBodySchema, firstIssue } from '@/lib/security/schemas';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { apiErrorResponse } from '@/lib/security/apiError';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const userId = user.id;

  let symbols: string[];
  try {
    symbols = await DbRepositoryService.getWatchlist(userId);
  } catch (error) {
    return apiErrorResponse(error, 'GET /api/market/watchlist', 'Could not load your watchlist.');
  }

  // ?details=1 adds each symbol's IPO record and live quote (used by the Watchlist tab).
  const details = new URL(request.url).searchParams.get('details') === '1';
  const items = details ? await getWatchlistDetails(symbols) : undefined;

  return NextResponse.json({
    success: true,
    data: symbols,
    symbols,
    ...(items ? { items, asOf: new Date().toISOString() } : {}),
    userId,
  });
}

export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return unauthorizedResponse();
    const userId = user.id;

    const parsed = WatchlistBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: firstIssue(parsed.error) }, { status: 400 });
    }
    const { symbol, companyName, action } = parsed.data;

    const result = await DbRepositoryService.toggleWatchlist(userId, symbol, companyName, action);

    return NextResponse.json({
      success: true,
      action: result.watchlisted ? 'added' : 'removed',
      symbol: result.symbol,
      watchlisted: result.watchlisted,
    });
  } catch (error) {
    return apiErrorResponse(error, 'POST /api/market/watchlist');
  }
}
