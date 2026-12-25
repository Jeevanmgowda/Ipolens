import { NextResponse } from 'next/server';
import { z } from 'zod';
import { readCookie } from '@/lib/security/googleNonce';
import { applyRateLimitHeaders, checkRateLimitDistributed } from '@/lib/security/rateLimiter';
import { createSession, setSessionCookie } from '@/lib/security/session';
import { TWO_FACTOR_COOKIE, clearChallengeCookie, twoFactorErrorResponse } from '@/lib/security/twoFactorApi';
import { getPublicUserById } from '@/services/authStore';
import { deleteChallenge, takeChallengeAttempt, verifyTwoFactorCode } from '@/services/twoFactorStore';

export const dynamic = 'force-dynamic';

const BodySchema = z.object({ code: z.string().trim().min(6).max(32) });

function startAgain(): NextResponse {
  const response = NextResponse.json(
    { success: false, restart: true, error: 'This sign-in has expired or had too many wrong codes. Sign in again.' },
    { status: 401 }
  );
  clearChallengeCookie(response);
  return response;
}

/** POST { code }: second sign-in step, with a code from the authenticator app or a recovery code. */
export async function POST(request: Request) {
  try {
    const challenge = readCookie(request, TWO_FACTOR_COOKIE);
    if (!challenge) return startAgain();
    const body = BodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) {
      return NextResponse.json({ success: false, error: 'Enter the 6-digit code from your authenticator app.' }, { status: 400 });
    }

    const pending = await takeChallengeAttempt(challenge);
    if (!pending) return startAgain();

    // Across challenges too, so restarting the sign-in does not buy more guesses.
    const throttle = await checkRateLimitDistributed(`2fa:${pending.userId}`, 'login');
    if (!throttle.allowed) {
      const limited = NextResponse.json(
        { success: false, error: `Too many codes tried. Try again in ${Math.ceil(throttle.resetSeconds / 60)} minutes.` },
        { status: 429 }
      );
      applyRateLimitHeaders(limited.headers, throttle);
      return limited;
    }

    if (!(await verifyTwoFactorCode(pending.userId, body.data.code))) {
      return NextResponse.json({ success: false, error: 'That code is not right, or was already used. Try the next one.' }, { status: 401 });
    }

    await deleteChallenge(challenge);
    const user = await getPublicUserById(pending.userId);
    if (!user) return startAgain();
    const { token, expiresAt } = await createSession(user.id, pending.rememberMe);
    const response = NextResponse.json({ success: true, user, message: 'Signed in successfully' });
    setSessionCookie(response, token, expiresAt);
    clearChallengeCookie(response);
    return response;
  } catch (err) {
    return twoFactorErrorResponse(err, 'POST /api/auth/two-factor');
  }
}
