import { NextResponse } from 'next/server';
import { DatabaseUnavailableError } from '@/db';
import { apiErrorResponse } from '@/lib/security/apiError';
import { createSession, setSessionCookie } from '@/lib/security/session';
import { TWO_FACTOR_CHALLENGE_MS, createTwoFactorChallenge, getTwoFactorStatus } from '@/services/twoFactorStore';
import type { User } from '@/types/auth';

/** Holds the pending sign-in between the password/Google step and the two-factor code. */
export const TWO_FACTOR_COOKIE = 'ipolens_2fa';

/**
 * Finishes a sign-in whose first step passed: a session, or a two-factor challenge when the
 * account has it on. Every sign-in route must end here so none can skip the second step.
 */
export async function completeSignIn(user: User, rememberMe: boolean, message: string): Promise<NextResponse> {
  if ((await getTwoFactorStatus(user.id)).enabled) {
    const token = await createTwoFactorChallenge(user.id, rememberMe);
    const response = NextResponse.json({ success: true, twoFactorRequired: true });
    response.cookies.set(TWO_FACTOR_COOKIE, token, {
      path: '/api/auth/two-factor',
      httpOnly: true,
      sameSite: 'strict',
      secure: process.env.NODE_ENV === 'production',
      maxAge: TWO_FACTOR_CHALLENGE_MS / 1000,
    });
    return response;
  }
  const { token, expiresAt } = await createSession(user.id, rememberMe);
  const response = NextResponse.json({ success: true, user, message });
  setSessionCookie(response, token, expiresAt);
  return response;
}

export function clearChallengeCookie(response: NextResponse): void {
  response.cookies.set(TWO_FACTOR_COOKIE, '', { path: '/api/auth/two-factor', maxAge: 0 });
}

export function twoFactorErrorResponse(err: unknown, route: string): NextResponse {
  if (err instanceof DatabaseUnavailableError) {
    return NextResponse.json({ success: false, error: 'Two-factor sign-in is temporarily unavailable. Try again.' }, { status: 503 });
  }
  return apiErrorResponse(err, route);
}
