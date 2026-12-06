import { NextResponse } from 'next/server';
import { DatabaseUnavailableError } from '@/db';
import { publicErrorMessage } from '@/lib/security/apiError';
import { requestLogger } from '@/lib/logger.util';
import { destroySession, extractTokenFromRequest } from '@/lib/security/session';
import { checkAppLockPin, type PinCheck } from '@/services/appLockStore';

export const SIGNED_OUT_MESSAGE = 'Too many wrong PINs. You have been signed out on this device.';

/** Signs this device out after too many wrong PINs. */
export async function lockedOutResponse(request: Request): Promise<NextResponse> {
  const token = extractTokenFromRequest(request);
  if (token) await destroySession(token);
  const res = NextResponse.json({ success: false, signedOut: true, error: SIGNED_OUT_MESSAGE }, { status: 401 });
  res.cookies.delete('ipolens_session');
  return res;
}

/**
 * Checks the current PIN before a change. Returns null when the change may go ahead,
 * or the response to send (wrong PIN, signed out).
 */
export async function requireCurrentPin(request: Request, userId: string, pin: unknown): Promise<NextResponse | null> {
  const check: PinCheck = await checkAppLockPin(userId, pin);
  if (check.status === 'ok' || check.status === 'not_set') return null;
  if (check.status === 'locked_out') return lockedOutResponse(request);
  return NextResponse.json(
    { success: false, error: 'Current PIN is incorrect.', attemptsLeft: check.attemptsLeft },
    { status: 403 }
  );
}

export function appLockErrorResponse(request: Request, err: unknown, where: string): NextResponse {
  if (err instanceof DatabaseUnavailableError) {
    return NextResponse.json({ success: false, error: 'App lock is temporarily unavailable. Try again.' }, { status: 503 });
  }
  requestLogger(request, where).error('Request failed', { err });
  return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
}
