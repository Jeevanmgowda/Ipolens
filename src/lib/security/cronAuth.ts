import { createHash, timingSafeEqual } from 'crypto';

/** Constant-time check of `Authorization: Bearer <CRON_SECRET>`; hashing hides the secret's length. */
export function isCronRequest(request: Request, secret: string | undefined = process.env.CRON_SECRET): boolean {
  if (!secret) return false;
  const header = request.headers.get('authorization') || '';
  const given = createHash('sha256').update(header).digest();
  const expected = createHash('sha256').update(`Bearer ${secret}`).digest();
  return timingSafeEqual(given, expected);
}
