import { NextResponse } from 'next/server';
import { DbRepositoryService } from '@/lib/services/db-repository.service';
import { getWatchlistDetails } from '@/lib/services/watchlist-details.service';
import { WatchlistBodySchema, firstIssue } from '@/lib/security/schemas';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { publicErrorMessage } from '@/lib/security/apiError';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const userId = user.id;

  const symbols = await DbRepositoryService.getWatchlist(userId);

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
    const { symbol, companyName } = parsed.data;

    const result = await DbRepositoryService.toggleWatchlist(userId, symbol, companyName);

    return NextResponse.json({
      success: true,
      action: result.watchlisted ? 'added' : 'removed',
      symbol: result.symbol,
      watchlisted: result.watchlisted,
    });
  } catch (error) {
    return NextResponse.json({ success: false, error: publicErrorMessage(error) }, { status: 500 });
  }
}
