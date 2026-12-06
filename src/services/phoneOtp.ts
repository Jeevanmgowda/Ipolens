import crypto from 'crypto';
import { and, desc, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { getDb, isDatabaseConfigured, reportDatabaseFailure, schema, type Database } from '@/db';

/**
 * One-time SMS codes for mobile sign-in.
 *
 * - 6-digit codes from a CSPRNG, valid for 5 minutes, single use.
 * - Only HMAC-SHA256(challenge id, phone, code) is stored, keyed by a server secret.
 * - At most 5 wrong guesses per code; a new code can be requested after 30 seconds.
 * - Sending a new code retires the previous ones for that number.
 */

export type OtpPurpose = 'signin' | 'link';

export const OTP_LENGTH = 6;
export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_MS = 30 * 1000;

interface Challenge {
  id: string;
  phone: string;
  codeHash: string;
  purpose: OtpPurpose;
  attempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}

const memoryChallenges = new Map<string, Challenge>();

let devKey: Buffer | null = null;
function otpKey(): Buffer {
  const secret = process.env.OTP_SECRET || process.env.NEXTAUTH_SECRET;
  if (secret && secret !== 'your_nextauth_secret_here') {
    return crypto.createHash('sha256').update('ipolens-otp:').update(secret).digest();
  }
  if (process.env.NODE_ENV === 'production') {
    // Codes must verify on any instance, so a per-process random key is not acceptable here.
    throw new Error('OTP_SECRET (or NEXTAUTH_SECRET) must be set to use SMS sign-in.');
  }
  devKey ??= crypto.randomBytes(32);
  return devKey;
}

function hashCode(challengeId: string, phone: string, code: string): string {
  return crypto.createHmac('sha256', otpKey()).update(`${challengeId}:${phone}:${code}`).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

function activeDb(): Database | null {
  if (!isDatabaseConfigured()) return null;
  try {
    return getDb();
  } catch (err) {
    reportDatabaseFailure('accessing OTP DB', err);
    return null;
  }
}

export function generateOtpCode(): string {
  return crypto.randomInt(0, 10 ** OTP_LENGTH).toString().padStart(OTP_LENGTH, '0');
}

async function latestChallenge(phone: string): Promise<Challenge | null> {
  const db = activeDb();
  if (db) {
    const rows = await db
      .select()
      .from(schema.phoneOtpChallengesTable)
      .where(eq(schema.phoneOtpChallengesTable.phone, phone))
      .orderBy(desc(schema.phoneOtpChallengesTable.createdAt))
      .limit(1);
    return (rows[0] as Challenge | undefined) ?? null;
  }
  let latest: Challenge | null = null;
  for (const c of memoryChallenges.values()) {
    if (c.phone === phone && (!latest || c.createdAt > latest.createdAt)) latest = c;
  }
  return latest;
}

/** Seconds the caller must wait before another code can be sent to this number (0 = now). */
export async function resendWaitSeconds(phone: string, now = Date.now()): Promise<number> {
  const latest = await latestChallenge(phone);
  if (!latest) return 0;
  const wait = latest.createdAt.getTime() + OTP_RESEND_COOLDOWN_MS - now;
  return wait > 0 ? Math.ceil(wait / 1000) : 0;
}

/** Creates a challenge for `phone` and returns its id and the plain code (to be sent by SMS, never returned to the client). */
export async function createOtpChallenge(phone: string, purpose: OtpPurpose): Promise<{ challengeId: string; code: string; expiresAt: Date }> {
  const challengeId = `otp_${crypto.randomUUID()}`;
  const code = generateOtpCode();
  const now = new Date();
  const challenge: Challenge = {
    id: challengeId,
    phone,
    codeHash: hashCode(challengeId, phone, code),
    purpose,
    attempts: 0,
    expiresAt: new Date(now.getTime() + OTP_TTL_MS),
    consumedAt: null,
    createdAt: now,
  };

  const db = activeDb();
  if (db) {
    await db.transaction(async (tx) => {
      // Retire earlier unused codes for this number, and drop rows older than a day.
      await tx
        .update(schema.phoneOtpChallengesTable)
        .set({ consumedAt: now })
        .where(and(eq(schema.phoneOtpChallengesTable.phone, phone), isNull(schema.phoneOtpChallengesTable.consumedAt)));
      await tx
        .delete(schema.phoneOtpChallengesTable)
        .where(lt(schema.phoneOtpChallengesTable.createdAt, new Date(now.getTime() - 24 * 60 * 60 * 1000)));
      await tx.insert(schema.phoneOtpChallengesTable).values(challenge);
    });
  } else {
    for (const [id, c] of memoryChallenges) {
      if (c.phone === phone || c.expiresAt.getTime() < now.getTime() - OTP_TTL_MS) memoryChallenges.delete(id);
    }
    memoryChallenges.set(challengeId, challenge);
  }
  return { challengeId, code, expiresAt: challenge.expiresAt };
}

/** Deletes a challenge whose SMS could not be sent, so it does not count towards the resend cooldown. */
export async function discardOtpChallenge(challengeId: string): Promise<void> {
  memoryChallenges.delete(challengeId);
  const db = activeDb();
  if (db) {
    await db.delete(schema.phoneOtpChallengesTable).where(eq(schema.phoneOtpChallengesTable.id, challengeId)).catch(() => {});
  }
}

export type OtpCheckResult =
  | { ok: true }
  | { ok: false; reason: 'invalid' | 'expired' | 'too_many_attempts'; attemptsLeft?: number };

/**
 * Checks `code` against the newest live challenge for `phone`.
 * A wrong code uses up one attempt. A right code is consumed only when `consume` is true,
 * so the sign-in form can ask a new user for their name without sending another SMS.
 */
export async function checkOtp(
  phone: string,
  code: string,
  purpose: OtpPurpose,
  { consume }: { consume: boolean }
): Promise<OtpCheckResult> {
  if (!/^\d{6}$/.test(code)) return { ok: false, reason: 'invalid' };
  const now = new Date();
  const db = activeDb();

  if (db) {
    const rows = await db
      .select()
      .from(schema.phoneOtpChallengesTable)
      .where(
        and(
          eq(schema.phoneOtpChallengesTable.phone, phone),
          eq(schema.phoneOtpChallengesTable.purpose, purpose),
          isNull(schema.phoneOtpChallengesTable.consumedAt),
          gt(schema.phoneOtpChallengesTable.expiresAt, now)
        )
      )
      .orderBy(desc(schema.phoneOtpChallengesTable.createdAt))
      .limit(1);
    const c = rows[0];
    if (!c) return { ok: false, reason: 'expired' };
    if (c.attempts >= OTP_MAX_ATTEMPTS) return { ok: false, reason: 'too_many_attempts' };

    if (!safeEqualHex(c.codeHash, hashCode(c.id, phone, code))) {
      // Atomic increment guarded by the limit, so parallel guesses cannot exceed it.
      const updated = await db
        .update(schema.phoneOtpChallengesTable)
        .set({ attempts: sql`${schema.phoneOtpChallengesTable.attempts} + 1` })
        .where(and(eq(schema.phoneOtpChallengesTable.id, c.id), lt(schema.phoneOtpChallengesTable.attempts, OTP_MAX_ATTEMPTS)))
        .returning({ attempts: schema.phoneOtpChallengesTable.attempts });
      const used = updated[0]?.attempts ?? OTP_MAX_ATTEMPTS;
      return used >= OTP_MAX_ATTEMPTS
        ? { ok: false, reason: 'too_many_attempts' }
        : { ok: false, reason: 'invalid', attemptsLeft: OTP_MAX_ATTEMPTS - used };
    }

    if (consume) {
      // Single use: only one concurrent request can flip consumed_at.
      const claimed = await db
        .update(schema.phoneOtpChallengesTable)
        .set({ consumedAt: now })
        .where(and(eq(schema.phoneOtpChallengesTable.id, c.id), isNull(schema.phoneOtpChallengesTable.consumedAt)))
        .returning({ id: schema.phoneOtpChallengesTable.id });
      if (claimed.length === 0) return { ok: false, reason: 'expired' };
    }
    return { ok: true };
  }

  let c: Challenge | null = null;
  for (const candidate of memoryChallenges.values()) {
    if (
      candidate.phone === phone &&
      candidate.purpose === purpose &&
      !candidate.consumedAt &&
      candidate.expiresAt > now &&
      (!c || candidate.createdAt > c.createdAt)
    ) {
      c = candidate;
    }
  }
  if (!c) return { ok: false, reason: 'expired' };
  if (c.attempts >= OTP_MAX_ATTEMPTS) return { ok: false, reason: 'too_many_attempts' };
  if (!safeEqualHex(c.codeHash, hashCode(c.id, phone, code))) {
    c.attempts += 1;
    return c.attempts >= OTP_MAX_ATTEMPTS
      ? { ok: false, reason: 'too_many_attempts' }
      : { ok: false, reason: 'invalid', attemptsLeft: OTP_MAX_ATTEMPTS - c.attempts };
  }
  if (consume) c.consumedAt = now;
  return { ok: true };
}

export function clearOtpChallengesForTesting(): void {
  memoryChallenges.clear();
}
