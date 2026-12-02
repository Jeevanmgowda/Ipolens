import { NextResponse } from 'next/server';
import { requestLogger } from '@/lib/logger.util';
import { z } from 'zod';
import { DatabaseUnavailableError } from '@/db';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { applyRateLimitHeaders, checkRateLimitDistributed } from '@/lib/security/rateLimiter';
import { publicErrorMessage } from '@/lib/security/apiError';
import { IpoRepository, todayIst } from '@/lib/repositories/ipo.repository';
import { canStillAlert } from '@/lib/allotmentWindow';
import { followIpo, isFollowing, unfollowIpo } from '@/lib/services/allotment/engine/notes';

export const dynamic = 'force-dynamic';

const SymbolSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[A-Za-z0-9&._-]+$/)
  .transform((s) => s.toUpperCase());

function fail(err: unknown, where: string, request: Request) {
  if (err instanceof DatabaseUnavailableError) {
    return NextResponse.json({ success: false, error: 'Allotment alerts are temporarily unavailable.' }, { status: 503 });
  }
  requestLogger(request, `/api/allotment/follow ${where}`).error('Request failed', { err });
  return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
}

const badSymbol = () => NextResponse.json({ success: false, error: 'A valid IPO symbol is required.' }, { status: 400 });

/** GET /api/allotment/follow?symbol=X -> whether the user gets the allotment-day alert for X. */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const symbol = SymbolSchema.safeParse(new URL(request.url).searchParams.get('symbol') ?? '');
  if (!symbol.success) return badSymbol();
  try {
    return NextResponse.json({ success: true, data: { symbol: symbol.data, following: await isFollowing(user.id, symbol.data) } });
  } catch (err) {
    return fail(err, 'GET', request);
  }
}

/**
 * POST /api/allotment/follow { symbol } -> alert me on this IPO's allotment day and when its registrar
 * link opens (in-app, push, WhatsApp). Refused once it is too late for an alert.
 */
export async function POST(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const limit = await checkRateLimitDistributed(`allotment-follow:${user.id}`, 'mutating');
  if (!limit.allowed) {
    const res = NextResponse.json({ success: false, error: `Too many requests. Try again in ${limit.resetSeconds}s.` }, { status: 429 });
    applyRateLimitHeaders(res.headers, limit);
    return res;
  }
  const body = z.object({ symbol: SymbolSchema }).safeParse(await request.json().catch(() => null));
  if (!body.success) return badSymbol();
  try {
    const ipo = await IpoRepository.getBySymbol(body.data.symbol);
    if (!ipo) return NextResponse.json({ success: false, error: 'IPO not found.' }, { status: 404 });
    if (!canStillAlert(ipo, todayIst())) {
      return NextResponse.json(
        { success: false, error: 'Allotment for this IPO is already over; open the registrar site to check your result.' },
        { status: 409 }
      );
    }
    await followIpo(user.id, ipo.symbol);
    return NextResponse.json({ success: true, data: { symbol: ipo.symbol, following: true, allotmentDate: ipo.allotmentDate, linkLiveAt: ipo.allotmentLinkLiveAt ?? null } });
  } catch (err) {
    return fail(err, 'POST', request);
  }
}

/** DELETE /api/allotment/follow?symbol=X -> stop the allotment-day alert. */
export async function DELETE(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const symbol = SymbolSchema.safeParse(new URL(request.url).searchParams.get('symbol') ?? '');
  if (!symbol.success) return badSymbol();
  try {
    await unfollowIpo(user.id, symbol.data);
    return NextResponse.json({ success: true, data: { symbol: symbol.data, following: false } });
  } catch (err) {
    return fail(err, 'DELETE', request);
  }
}
