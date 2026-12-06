import { eq, sql } from 'drizzle-orm';
import { DatabaseUnavailableError, getDb, isDatabaseConfigured, schema, type Database } from '@/db';
import { hashPassword, verifyPassword } from '@/lib/security/passwordHash';
import { DEFAULT_AUTO_LOCK_SECONDS, MAX_PIN_ATTEMPTS, isValidPin } from '@/lib/appLockRules';

/**
 * Account-wide app lock: one PIN per account, so the same lock follows the user to every device
 * they sign in on. Only a PBKDF2 hash is stored, and PINs are only ever checked here, with a
 * per-account cap on wrong attempts (a 4-digit PIN must never be checkable offline).
 */

export interface AppLockStatus {
  enabled: boolean;
  pinLength?: number;
  autoLockSeconds?: number;
}

export type PinCheck =
  | { status: 'ok' }
  | { status: 'wrong'; attemptsLeft: number }
  /** Too many wrong PINs: the caller must sign this device out. The counter starts again. */
  | { status: 'locked_out' }
  | { status: 'not_set' };

interface LockRecord {
  pinHash: string;
  pinSalt: string;
  pinLength: number;
  autoLockSeconds: number;
  failedAttempts: number;
}

/** Development without a database only; production always needs Postgres. */
const memoryLocks = new Map<string, LockRecord>();

function activeDb(): Database | null {
  if (!isDatabaseConfigured()) {
    if (process.env.NODE_ENV === 'production') throw new DatabaseUnavailableError();
    return null;
  }
  return getDb();
}

async function readLock(userId: string): Promise<LockRecord | null> {
  const db = activeDb();
  if (!db) return memoryLocks.get(userId) ?? null;
  const [row] = await db
    .select()
    .from(schema.userAppLocksTable)
    .where(eq(schema.userAppLocksTable.userId, userId))
    .limit(1);
  return row ?? null;
}

export async function getAppLockStatus(userId: string): Promise<AppLockStatus> {
  const lock = await readLock(userId);
  return lock ? { enabled: true, pinLength: lock.pinLength, autoLockSeconds: lock.autoLockSeconds } : { enabled: false };
}

/** Turns the lock on, or replaces the PIN. Keeps the auto-lock time unless one is given. */
export async function setAppLockPin(userId: string, pin: string, autoLockSeconds?: number): Promise<AppLockStatus> {
  if (!isValidPin(pin)) throw new Error('Invalid PIN');
  const { hash, salt } = hashPassword(pin);
  const existing = await readLock(userId);
  const record: LockRecord = {
    pinHash: hash,
    pinSalt: salt,
    pinLength: pin.length,
    autoLockSeconds: autoLockSeconds ?? existing?.autoLockSeconds ?? DEFAULT_AUTO_LOCK_SECONDS,
    failedAttempts: 0,
  };
  const db = activeDb();
  if (!db) {
    memoryLocks.set(userId, record);
  } else {
    const now = new Date();
    await db
      .insert(schema.userAppLocksTable)
      .values({ userId, ...record, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: schema.userAppLocksTable.userId, set: { ...record, updatedAt: now } });
  }
  return { enabled: true, pinLength: record.pinLength, autoLockSeconds: record.autoLockSeconds };
}

export async function setAppLockAutoLock(userId: string, autoLockSeconds: number): Promise<boolean> {
  const db = activeDb();
  if (!db) {
    const lock = memoryLocks.get(userId);
    if (!lock) return false;
    lock.autoLockSeconds = autoLockSeconds;
    return true;
  }
  const updated = await db
    .update(schema.userAppLocksTable)
    .set({ autoLockSeconds, updatedAt: new Date() })
    .where(eq(schema.userAppLocksTable.userId, userId))
    .returning({ userId: schema.userAppLocksTable.userId });
  return updated.length > 0;
}

export async function removeAppLock(userId: string): Promise<void> {
  const db = activeDb();
  if (!db) {
    memoryLocks.delete(userId);
    return;
  }
  await db.delete(schema.userAppLocksTable).where(eq(schema.userAppLocksTable.userId, userId));
}

async function recordFailure(userId: string, lock: LockRecord): Promise<PinCheck> {
  const db = activeDb();
  let failed: number;
  if (!db) {
    lock.failedAttempts += 1;
    failed = lock.failedAttempts;
  } else {
    // Atomic, so parallel guesses from several devices are all counted.
    const [row] = await db
      .update(schema.userAppLocksTable)
      .set({ failedAttempts: sql`${schema.userAppLocksTable.failedAttempts} + 1` })
      .where(eq(schema.userAppLocksTable.userId, userId))
      .returning({ failedAttempts: schema.userAppLocksTable.failedAttempts });
    failed = row?.failedAttempts ?? MAX_PIN_ATTEMPTS;
  }
  if (failed < MAX_PIN_ATTEMPTS) return { status: 'wrong', attemptsLeft: MAX_PIN_ATTEMPTS - failed };
  // This device is signed out; a password or Google sign-in is needed before the next attempts.
  await resetFailures(userId);
  return { status: 'locked_out' };
}

async function resetFailures(userId: string): Promise<void> {
  const db = activeDb();
  if (!db) {
    const lock = memoryLocks.get(userId);
    if (lock) lock.failedAttempts = 0;
    return;
  }
  await db
    .update(schema.userAppLocksTable)
    .set({ failedAttempts: 0 })
    .where(eq(schema.userAppLocksTable.userId, userId));
}

/** Checks a PIN against the account's lock, counting wrong attempts. */
export async function checkAppLockPin(userId: string, pin: unknown): Promise<PinCheck> {
  const lock = await readLock(userId);
  if (!lock) return { status: 'not_set' };
  if (!isValidPin(pin) || !verifyPassword(pin, lock.pinHash, lock.pinSalt)) return recordFailure(userId, lock);
  if (lock.failedAttempts > 0) await resetFailures(userId);
  return { status: 'ok' };
}

/** Test-only: forget in-memory locks. */
export function clearMemoryAppLocksForTesting(): void {
  memoryLocks.clear();
}
