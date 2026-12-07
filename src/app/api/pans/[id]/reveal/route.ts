import { NextResponse } from 'next/server';
import { DbRepositoryService } from '@/lib/services/db-repository.service';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { applyRateLimitHeaders, checkRateLimitDistributed } from '@/lib/security/rateLimiter';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, private' };

/**
 * Returns the full PAN of one of the signed-in user's own family profiles, decrypted
 * on demand when they press the eye toggle. Never cached; rate-limited per user.
 */
export async function GET(request: Request, props: { params: Promise<{ id: string }> }) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();

  const limit = await checkRateLimitDistributed(`pan-reveal:${user.id}`, 'mutating');
  if (!limit.allowed) {
    const res = NextResponse.json(
      { success: false, error: `Too many requests. Try again in ${limit.resetSeconds}s.` },
      { status: 429, headers: NO_STORE }
    );
    applyRateLimitHeaders(res.headers, limit);
    return res;
  }

  const { id } = await props.params;
  if (!id || id.length > 100) {
    return NextResponse.json({ success: false, error: 'Invalid profile id' }, { status: 400, headers: NO_STORE });
  }

  const pan = await DbRepositoryService.revealPan(user.id, id);
  if (!pan) {
    return NextResponse.json({ success: false, error: 'PAN not available' }, { status: 404, headers: NO_STORE });
  }
  return NextResponse.json({ success: true, pan }, { headers: NO_STORE });
}
