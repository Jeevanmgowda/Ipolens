import { NextResponse } from 'next/server';
import { z } from 'zod';
import { DatabaseUnavailableError } from '@/db';
import { requestLogger } from '@/lib/logger.util';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { applyRateLimitHeaders, checkRateLimitDistributed } from '@/lib/security/rateLimiter';
import { publicErrorMessage } from '@/lib/security/apiError';
import { getAutoAllotmentCheck, setAutoAllotmentCheck } from '@/lib/services/allotment/engine/notes';

export const dynamic = 'force-dynamic';

const Body = z.object({ enabled: z.boolean() });

function fail(err: unknown, where: string, request: Request) {
  if (err instanceof DatabaseUnavailableError) {
    return NextResponse.json({ success: false, error: 'This setting is temporarily unavailable.' }, { status: 503 });
  }
  requestLogger(request, `/api/user/allotment-auto-check ${where}`).error('Request failed', { err });
  return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
}

/** GET -> whether the user's saved PANs are looked up at the registrar automatically once allotment is out. */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  try {
    return NextResponse.json({ success: true, data: { enabled: await getAutoAllotmentCheck(user.id) } });
  } catch (err) {
    return fail(err, 'GET', request);
  }
}

/** PUT { enabled } -> turns the automatic look-up of the user's saved PANs on or off. */
export async function PUT(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const limit = await checkRateLimitDistributed(`allotment-auto-check:${user.id}`, 'mutating');
  if (!limit.allowed) {
    const res = NextResponse.json({ success: false, error: `Too many requests. Try again in ${limit.resetSeconds}s.` }, { status: 429 });
    applyRateLimitHeaders(res.headers, limit);
    return res;
  }
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ success: false, error: 'Send { "enabled": true } or { "enabled": false }.' }, { status: 400 });
  try {
    const saved = await setAutoAllotmentCheck(user.id, parsed.data.enabled);
    if (!saved) return NextResponse.json({ success: false, error: 'This setting needs an account saved in the database.' }, { status: 409 });
    return NextResponse.json({ success: true, data: { enabled: parsed.data.enabled } });
  } catch (err) {
    return fail(err, 'PUT', request);
  }
}
