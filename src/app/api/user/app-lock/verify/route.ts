import { NextResponse } from 'next/server';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { appLockErrorResponse, lockedOutResponse } from '@/lib/security/appLockApi';
import { checkAppLockPin } from '@/services/appLockStore';

export const dynamic = 'force-dynamic';

/**
 * POST { pin }: unlock with the account's PIN. Wrong PINs are counted across all of the
 * account's devices; the fifth in a row signs this device out.
 */
export async function POST(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  try {
    const body = (await request.json().catch(() => null)) as { pin?: unknown } | null;
    const check = await checkAppLockPin(user.id, body?.pin);
    if (check.status === 'ok' || check.status === 'not_set') {
      return NextResponse.json({ success: true, data: { unlocked: true, enabled: check.status === 'ok' } });
    }
    if (check.status === 'locked_out') return lockedOutResponse(request);
    return NextResponse.json(
      { success: false, error: 'Wrong PIN.', attemptsLeft: check.attemptsLeft },
      { status: 403 }
    );
  } catch (err) {
    return appLockErrorResponse(request, err, 'app-lock verify');
  }
}
