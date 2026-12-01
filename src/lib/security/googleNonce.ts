/** HttpOnly cookie holding the one-time Google sign-in nonce (see /api/auth/google/nonce). */
export const GOOGLE_NONCE_COOKIE = 'ipolens_g_nonce';

const NONCE_SLOT_PATTERN = /^[A-Za-z0-9_-]{8,32}$/;

/** Returns the slot-scoped nonce cookie name when a valid slot id is supplied, preserving default fallback. */
export function getGoogleNonceCookieName(slot?: unknown): string {
  if (typeof slot === 'string' && NONCE_SLOT_PATTERN.test(slot)) {
    return `${GOOGLE_NONCE_COOKIE}_${slot}`;
  }
  return GOOGLE_NONCE_COOKIE;
}

export function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}
