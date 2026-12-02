import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { GOOGLE_NONCE_COOKIE, getGoogleNonceCookieName } from '@/lib/security/googleNonce';
import { getGoogleClientId } from '@/lib/security/googleIdToken';

export const dynamic = 'force-dynamic';

const GOOGLE_CLIENT_ID_PATTERN = /^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/;

/**
 * Issues a one-time nonce for Google Identity Services. The browser passes it to
 * google.accounts.id.initialize; Google embeds it in the ID token; /api/auth/google
 * accepts the token only if the nonce matches this HttpOnly cookie
 * (docs/security/AUDIT_2026-11-27.md, C1: a captured ID token cannot be replayed).
 */
export async function GET(request?: Request) {
  const clientId = getGoogleClientId().trim();
  const configured = Boolean(
    clientId && !clientId.includes('your_') && GOOGLE_CLIENT_ID_PATTERN.test(clientId)
  );
  const slot = request ? new URL(request.url).searchParams.get('slot') : null;
  const cookieName = getGoogleNonceCookieName(slot);
  const nonce = crypto.randomBytes(24).toString('base64url');
  const response = NextResponse.json({
    success: true,
    nonce,
    nonceSlot: cookieName !== GOOGLE_NONCE_COOKIE ? slot : null,
    configured,
    clientId: configured ? clientId : null,
  });
  response.cookies.set(cookieName, nonce, {
    path: '/api/auth/google',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 10 * 60,
  });
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
