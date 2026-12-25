import crypto from 'crypto';
import { and, eq, gt, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { getDb, isDatabaseConfigured, schema } from '@/db';
import { openSecret, sealSecret } from '@/lib/security/panEncryption';
import { base32Encode, generateTotpSecret, matchTotpStep } from '@/lib/security/totp';

/**
 * Two-factor sign-in with an authenticator app. Needs Postgres: without a database nobody can
 * enrol, so sign-in has nothing to check. A database that is configured but unreachable throws,
 * so an outage can never skip the second step.
 */

export const TWO_FACTOR_CHALLENGE_MS = 5 * 60 * 1000;
export const MAX_CHALLENGE_ATTEMPTS = 5;
const RECOVERY_CODE_COUNT = 10;
const PURPOSE = 'two-factor';

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const t = schema.userTwoFactorTable;
const c = schema.twoFactorChallengesTable;

/** Postgres "undefined_table": migration 0012 has not run yet, so no account can have enrolled. */
function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '42P01' || e?.cause?.code === '42P01';
}

export interface TwoFactorStatus {
  /** False when two-factor sign-in cannot be set up here (no database, or migration pending). */
  available: boolean;
  enabled: boolean;
  recoveryCodesLeft: number;
}

export async function getTwoFactorStatus(userId: string): Promise<TwoFactorStatus> {
  const off = { enabled: false, recoveryCodesLeft: 0 };
  if (!isDatabaseConfigured()) return { available: false, ...off };
  try {
    const [row] = await getDb()
      .select({ enabledAt: t.enabledAt, codes: t.recoveryCodeHashes })
      .from(t)
      .where(eq(t.userId, userId))
      .limit(1);
    return row?.enabledAt ? { available: true, enabled: true, recoveryCodesLeft: row.codes.length } : { available: true, ...off };
  } catch (err) {
    if (isMissingTable(err)) return { available: false, ...off };
    throw err;
  }
}

/** Stores a new, not yet active secret. Returns null when two-factor is already on. */
export async function beginTwoFactorSetup(userId: string): Promise<string | null> {
  const secret = generateTotpSecret();
  const now = new Date();
  const fresh = { secretEncrypted: sealSecret(PURPOSE, secret), lastUsedStep: 0, recoveryCodeHashes: [], updatedAt: now };
  const saved = await getDb()
    .insert(t)
    .values({ userId, ...fresh, createdAt: now })
    // The guard keeps a second tab from replacing a secret that is already protecting the account.
    .onConflictDoUpdate({ target: t.userId, set: fresh, setWhere: isNull(t.enabledAt) })
    .returning({ userId: t.userId });
  return saved.length > 0 ? secret : null;
}

/** Turns two-factor on once the app shows a valid code. Returns the recovery codes, shown only once. */
export async function confirmTwoFactorSetup(userId: string, code: string, nowMs = Date.now()): Promise<string[] | null> {
  const db = getDb();
  const [row] = await db.select().from(t).where(and(eq(t.userId, userId), isNull(t.enabledAt))).limit(1);
  const step = row && matchTotpStep(openSecret(PURPOSE, row.secretEncrypted), code, nowMs);
  if (!step) return null;
  // 80 random bits each: too many to guess, so a plain hash is enough and they still work if the encryption key is lost.
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => base32Encode(crypto.randomBytes(10)).toLowerCase());
  const now = new Date(nowMs);
  const updated = await db
    .update(t)
    .set({ enabledAt: now, lastUsedStep: step, recoveryCodeHashes: codes.map(sha256), updatedAt: now })
    .where(and(eq(t.userId, userId), isNull(t.enabledAt), eq(t.secretEncrypted, row.secretEncrypted)))
    .returning({ userId: t.userId });
  return updated.length > 0 ? codes.map((v) => v.match(/.{4}/g)!.join('-')) : null;
}

/**
 * Checks an authenticator or recovery code. Each works once: the accepting update is conditional,
 * so two simultaneous requests cannot both use the same code.
 */
export async function verifyTwoFactorCode(userId: string, input: string, nowMs = Date.now()): Promise<boolean> {
  const db = getDb();
  const code = input.replace(/[\s-]/g, '').toLowerCase();
  const enabled = and(eq(t.userId, userId), isNotNull(t.enabledAt));

  if (/^[a-z2-7]{16}$/.test(code)) {
    const hash = sha256(code);
    const used = await db
      .update(t)
      .set({ recoveryCodeHashes: sql`${t.recoveryCodeHashes} - ${hash}::text`, updatedAt: new Date(nowMs) })
      .where(and(enabled, sql`jsonb_exists(${t.recoveryCodeHashes}, ${hash}::text)`))
      .returning({ userId: t.userId });
    return used.length > 0;
  }

  const [row] = await db.select().from(t).where(enabled).limit(1);
  const step = row && matchTotpStep(openSecret(PURPOSE, row.secretEncrypted), code, nowMs);
  if (!step) return false;
  const used = await db
    .update(t)
    .set({ lastUsedStep: step, updatedAt: new Date(nowMs) })
    .where(and(enabled, lt(t.lastUsedStep, step)))
    .returning({ userId: t.userId });
  return used.length > 0;
}

export async function removeTwoFactor(userId: string): Promise<void> {
  await getDb().delete(t).where(eq(t.userId, userId));
}

/** Records that the first sign-in step passed. Returns the token for the challenge cookie. */
export async function createTwoFactorChallenge(userId: string, rememberMe: boolean): Promise<string> {
  const token = crypto.randomBytes(32).toString('hex');
  await getDb().insert(c).values({ id: sha256(token), userId, rememberMe, expiresAt: new Date(Date.now() + TWO_FACTOR_CHALLENGE_MS) });
  return token;
}

/** Counts an attempt and returns whose sign-in it is; null when expired, used up or unknown. */
export async function takeChallengeAttempt(token: string): Promise<{ userId: string; rememberMe: boolean } | null> {
  const [row] = await getDb()
    .update(c)
    .set({ attempts: sql`${c.attempts} + 1` })
    .where(and(eq(c.id, sha256(token)), gt(c.expiresAt, new Date()), lt(c.attempts, MAX_CHALLENGE_ATTEMPTS)))
    .returning({ userId: c.userId, rememberMe: c.rememberMe });
  return row ?? null;
}

export async function deleteChallenge(token: string): Promise<void> {
  await getDb().delete(c).where(eq(c.id, sha256(token)));
}

export async function deleteExpiredChallenges(now = new Date()): Promise<void> {
  await getDb().delete(c).where(lt(c.expiresAt, now));
}
