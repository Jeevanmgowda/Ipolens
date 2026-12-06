import { NextResponse } from 'next/server';
import { requestLogger } from '@/lib/logger.util';
import { z } from 'zod';
import { DatabaseUnavailableError } from '@/db';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { applyRateLimitHeaders, checkRateLimitDistributed } from '@/lib/security/rateLimiter';
import { publicErrorMessage } from '@/lib/security/apiError';
import { checkFamilyAllotment } from '@/lib/services/allotment/engine/family-check';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const Body = z.object({ symbol: z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9&._-]+$/) });

/** POST /api/allotment/check-family: checks every family PAN application the user recorded for one IPO. */
export async function POST(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();

  const limit = await checkRateLimitDistributed(`allotment-family:${user.id}`, 'allotmentFamily');
  if (!limit.allowed) {
    const res = NextResponse.json({ success: false, error: `Too many family checks. Try again in ${limit.resetSeconds}s.` }, { status: 429 });
    applyRateLimitHeaders(res.headers, limit);
    return res;
  }

  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ success: false, error: 'A valid IPO symbol is required.' }, { status: 400 });

  try {
    const summary = await checkFamilyAllotment(user.id, parsed.data.symbol.toUpperCase());
    if (!summary) {
      return NextResponse.json({ success: false, error: `No IPO or applications found for ${parsed.data.symbol}.` }, { status: 404 });
    }
    if (!summary.members.length) {
      return NextResponse.json(
        {
          success: false,
          code: 'NO_FAMILY_APPLICATIONS',
          error: `No family applications are recorded for ${summary.companyName.trim().replace(/\.+$/, '')}. Add them in Family PANs first, or check one PAN at a time.`,
          data: { registrar: summary.registrar, fallbackUrl: summary.fallbackUrl },
        },
        { status: 404 }
      );
    }
    return NextResponse.json({ success: true, data: summary });
  } catch (err) {
    if (err instanceof DatabaseUnavailableError) {
      return NextResponse.json(
        { success: false, error: 'Family checks are temporarily unavailable. Use the registrar link instead.' },
        { status: 503 }
      );
    }
    requestLogger(request, '/api/allotment/check-family').error('Request failed', { err });
    return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
  }
}
