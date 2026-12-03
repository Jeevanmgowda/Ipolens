import { NextResponse } from 'next/server';
import { authenticateOrRegisterGoogleUser } from '@/services/authStore';
import { createSession, destroyAllSessionsForUser } from '@/lib/security/session';
import { verifyGoogleIdToken } from '@/lib/security/googleIdToken';
import { getGoogleNonceCookieName, readCookie } from '@/lib/security/googleNonce';
import { sanitizeString } from '@/lib/security/sanitize';
import { DatabaseUnavailableError } from '@/db';
import { GoogleAuthPayload } from '@/types/auth';

export const dynamic = 'force-dynamic';

/**
 * Google Sign-In / Sign-Up endpoint.
 * Identity fields (email, name, avatar, Google ID) are taken ONLY from a
 * server-verified Google ID token (`credential`) bound to the one-time nonce cookie.
 * Credential-less payloads are rejected in every environment.
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as Partial<GoogleAuthPayload> | null;
    if (!body || typeof body.credential !== 'string' || !body.credential.trim()) {
      return NextResponse.json(
        { success: false, error: 'A verified Google ID token credential is required.' },
        { status: 401 }
      );
    }

    const nonceCookieName = getGoogleNonceCookieName(body.nonceSlot);
    let claims;
    try {
      // The token must carry the one-time nonce issued to this browser (replay protection).
      claims = await verifyGoogleIdToken(body.credential.trim(), {
        expectedNonce: readCookie(request, nonceCookieName) || '',
      });
    } catch (err) {
      console.warn('[Auth] Google ID token rejected:', err instanceof Error ? err.message : err);
      return NextResponse.json(
        { success: false, error: 'Google sign-in could not be verified. Please try again.' },
        { status: 401 }
      );
    }

    const payload: GoogleAuthPayload = {
      email: claims.email,
      name: claims.name || claims.email.split('@')[0],
      avatarUrl: claims.picture,
      googleId: claims.sub.trim(),
      hostedDomain:
        typeof claims.hd === 'string' && claims.hd.trim() ? claims.hd.trim().toLowerCase() : undefined,
      investorCategory: body.investorCategory,
      primaryPan: typeof body.primaryPan === 'string' && body.primaryPan.trim()
        ? sanitizeString(body.primaryPan).toUpperCase()
        : undefined,
    };

    const result = await authenticateOrRegisterGoogleUser(payload);

    if (!result.valid || !result.user) {
      return NextResponse.json(
        { success: false, error: result.error || 'Google authentication failed' },
        { status: result.statusCode ?? 400 }
      );
    }

    if (result.linkedExistingAccount) {
      // The account's old password was just replaced; sign out anyone still using it.
      await destroyAllSessionsForUser(result.user.id);
    }

    const { token, expiresAt } = await createSession(result.user.id, false); // 1-day default; 30 days only via sign-in "remember me" (audit L4)
    const maxAgeSeconds = Math.floor((expiresAt.getTime() - Date.now()) / 1000);

    const response = NextResponse.json({
      success: true,
      user: result.user,
      message: 'Signed in with Google successfully',
    });

    response.cookies.set('ipolens_session', token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: maxAgeSeconds,
    });

    // One-time use: clear the sign-in nonce.
    response.cookies.set(nonceCookieName, '', { path: '/api/auth/google', maxAge: 0 });

    return response;
  } catch (err) {
    if (err instanceof DatabaseUnavailableError) {
      return NextResponse.json(
        { success: false, error: 'Authentication service temporarily unavailable. Please try again.' },
        { status: 503 }
      );
    }
    console.error('[Auth] Google sign-in error:', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}
