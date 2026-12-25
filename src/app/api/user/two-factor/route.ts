import { NextResponse } from 'next/server';
import { encode } from 'uqr';
import { z } from 'zod';
import { isFeatureEnabled } from '@/lib/featureFlags';
import { checkRateLimitDistributed } from '@/lib/security/rateLimiter';
import {
  destroyOtherSessionsForUser,
  extractTokenFromRequest,
  getAuthenticatedUser,
  isFreshSession,
  unauthorizedResponse,
} from '@/lib/security/session';
import { otpauthUri } from '@/lib/security/totp';
import { twoFactorErrorResponse } from '@/lib/security/twoFactorApi';
import { SITE_NAME } from '@/lib/site';
import {
  beginTwoFactorSetup,
  confirmTwoFactorSetup,
  getTwoFactorStatus,
  removeTwoFactor,
  verifyTwoFactorCode,
} from '@/services/twoFactorStore';

export const dynamic = 'force-dynamic';

const CodeSchema = z.object({ code: z.string().trim().min(6).max(32) });
const NO_STORE = { 'Cache-Control': 'no-store, private' };

const fail = (error: string, status: number, extra: object = {}) =>
  NextResponse.json({ success: false, error, ...extra }, { status, headers: NO_STORE });

/** Guesses are capped per account; the budget is shared with the sign-in step. */
async function readCode(request: Request, userId: string): Promise<{ code: string } | { denied: NextResponse }> {
  const body = CodeSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return { denied: fail('Enter the 6-digit code from your authenticator app.', 400) };
  const throttle = await checkRateLimitDistributed(`2fa:${userId}`, 'login');
  if (!throttle.allowed) {
    return { denied: fail(`Too many codes tried. Try again in ${Math.ceil(throttle.resetSeconds / 60)} minutes.`, 429) };
  }
  return { code: body.data.code };
}

/** GET: whether two-factor sign-in is on and how many recovery codes are left. */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  try {
    const status = await getTwoFactorStatus(user.id);
    const canSetUp = status.available && !status.enabled && isFeatureEnabled('two_factor_setup', user.id);
    return NextResponse.json({ success: true, data: { ...status, canSetUp } }, { headers: NO_STORE });
  } catch (err) {
    return twoFactorErrorResponse(err, 'GET /api/user/two-factor');
  }
}

/** POST: start set-up. Returns the secret and its QR code; nothing changes until PUT confirms a code. */
export async function POST(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  try {
    if (!isFeatureEnabled('two_factor_setup', user.id)) return fail('Two-factor set-up is not available right now.', 403);
    if (!(await getTwoFactorStatus(user.id)).available) return fail('Two-factor sign-in is not available on this server.', 503);
    // Someone who only got hold of an open session must not be able to lock the owner out.
    if (!(await isFreshSession(request))) {
      return fail('For your security, sign in again before turning this on.', 403, { signInAgain: true });
    }
    const secret = await beginTwoFactorSetup(user.id);
    if (!secret) return fail('Two-factor sign-in is already on.', 409);
    const uri = otpauthUri(secret, user.email, SITE_NAME);
    const qr = encode(uri, { ecc: 'M', border: 2 }).data;
    return NextResponse.json({ success: true, data: { secret, uri, qr } }, { headers: NO_STORE });
  } catch (err) {
    return twoFactorErrorResponse(err, 'POST /api/user/two-factor');
  }
}

/** PUT { code }: confirm set-up. Returns the recovery codes once and signs out other devices. */
export async function PUT(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  try {
    const input = await readCode(request, user.id);
    if ('denied' in input) return input.denied;
    const recoveryCodes = await confirmTwoFactorSetup(user.id, input.code);
    if (!recoveryCodes) return fail('That code is not right. Check the time on your phone and try the next code.', 400);
    await destroyOtherSessionsForUser(user.id, extractTokenFromRequest(request)!);
    return NextResponse.json({ success: true, data: { recoveryCodes } }, { headers: NO_STORE });
  } catch (err) {
    return twoFactorErrorResponse(err, 'PUT /api/user/two-factor');
  }
}

/** DELETE { code }: turn two-factor off, with an authenticator or recovery code. */
export async function DELETE(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  try {
    const input = await readCode(request, user.id);
    if ('denied' in input) return input.denied;
    if (!(await verifyTwoFactorCode(user.id, input.code))) return fail('That code is not right, or was already used.', 403);
    await removeTwoFactor(user.id);
    return NextResponse.json({ success: true, data: { enabled: false } }, { headers: NO_STORE });
  } catch (err) {
    return twoFactorErrorResponse(err, 'DELETE /api/user/two-factor');
  }
}
