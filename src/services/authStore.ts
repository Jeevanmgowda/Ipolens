import crypto from 'crypto';
import { demoAccountsEnabled } from '../lib/security/guards';
import { User, SignInCredentials, SignUpCredentials, GoogleAuthPayload } from '../types/auth';
import { isValidEmail } from '../lib/security/sanitize';
import { phoneAccountEmail } from '../lib/security/phone';
import { isValidPan } from './duplicateEnforcer';
import { hashPassword, verifyPassword } from '../lib/security/passwordHash';
import { encryptPan, hashPanForLookup, isRawPan, maskPan } from '../lib/security/panEncryption';
import { and, count, eq, isNull } from 'drizzle-orm';
import {
  DatabaseUnavailableError,
  getDb,
  isDatabaseConfigured,
  isPostgresConfigured,
  reportDatabaseFailure,
  schema,
  type Database,
} from '../db';

export interface RegisteredUserRecord extends User {
  passwordHash: string;
  passwordSalt?: string;
  googleSub?: string;
  /** Server-only HMAC of the primary PAN; `primaryPan` itself is stored masked. */
  primaryPanHash?: string;
}

const UNVERIFIED_GOOGLE_LINK_ERROR =
  'An account with this email already exists using password sign-in. Sign in with your password instead.';
const DIFFERENT_GOOGLE_ACCOUNT_ERROR = 'This email is already linked to a different Google account.';

const GOOGLE_CONSUMER_DOMAINS: ReadonlySet<string> = new Set(['gmail.com', 'googlemail.com']);

function isVerifiedHostedDomain(email: string, hostedDomain?: string): boolean {
  const hd = hostedDomain?.trim().toLowerCase();
  if (!hd) return false;
  const emailDomain = email.trim().toLowerCase().split('@')[1] || '';
  if (!emailDomain || GOOGLE_CONSUMER_DOMAINS.has(emailDomain)) return false;
  return hd === emailDomain;
}

/**
 * Google is the mailbox provider for gmail.com / googlemail.com, so a verified ID token
 * (email_verified is enforced in verifyGoogleIdToken) proves ownership of the address.
 */
function isGoogleOwnedMailbox(email: string): boolean {
  const emailDomain = email.trim().toLowerCase().split('@')[1] || '';
  return GOOGLE_CONSUMER_DOMAINS.has(emailDomain);
}

/**
 * Whether a Google sign-in may be linked to an existing, unlinked account with the same email.
 * Linking replaces the account's password and revokes its sessions (see `linkedExistingAccount`),
 * because password sign-up never verified the email: anyone could have pre-registered it.
 */
function canLinkGoogleToExistingAccount(email: string, hostedDomain?: string): boolean {
  return isGoogleOwnedMailbox(email) || isVerifiedHostedDomain(email, hostedDomain);
}

/** Masks a raw PAN and computes its lookup hash (docs/security/AUDIT_2026-11-27.md, M8). */
function securePrimaryPan(raw?: string): { primaryPan?: string; primaryPanHash?: string } {
  if (!raw) return { primaryPan: undefined, primaryPanHash: undefined };
  const clean = raw.trim().toUpperCase();
  if (isRawPan(clean)) return { primaryPan: maskPan(clean), primaryPanHash: hashPanForLookup(clean) };
  return { primaryPan: clean, primaryPanHash: undefined };
}

/**
 * The only shape of a user that may leave the server: an explicit allowlist, so
 * password hashes, salts and PAN hashes can never be returned by accident (L5).
 * A raw primary PAN (e.g. a legacy DB row) is masked on the way out (M8).
 */
export function toPublicUser(record: User & Partial<RegisteredUserRecord>): User {
  const primaryPan = record.primaryPan && isRawPan(record.primaryPan) ? maskPan(record.primaryPan) : record.primaryPan;
  return {
    id: record.id,
    name: record.name,
    email: record.email,
    phone: record.phone,
    avatarUrl: record.avatarUrl,
    role: record.role,
    investorCategory: record.investorCategory,
    primaryPan,
    panCount: record.panCount,
    dematCount: record.dematCount,
    createdAt: record.createdAt,
  };
}

/**
 * Lazy migration for users rows saved before primary_pan_hash existed (audit M8):
 * a plain-text primary_pan is replaced by its masked form plus the keyed hash.
 * Returns the secured values; the database write is best effort.
 */
function getActiveDb(): Database | null {
  if (!isDatabaseConfigured()) {
    if (process.env.NODE_ENV === 'production') {
      throw new DatabaseUnavailableError();
    }
    return null;
  }
  try {
    return getDb();
  } catch (err) {
    if (process.env.NODE_ENV === 'production') {
      throw err instanceof DatabaseUnavailableError ? err : new DatabaseUnavailableError();
    }
    reportDatabaseFailure('accessing auth DB', err);
    return null;
  }
}

export async function secureLegacyPrimaryPan(
  userId: string,
  storedPan: string | null | undefined
): Promise<{ primaryPan?: string; primaryPanHash?: string }> {
  const secured = securePrimaryPan(storedPan || undefined);
  const activeDb = getActiveDb();
  if (!storedPan || !isRawPan(storedPan) || !activeDb) return secured;
  try {
    await activeDb
      .update(schema.usersTable)
      .set({ primaryPan: secured.primaryPan ?? null, primaryPanHash: secured.primaryPanHash ?? null })
      .where(eq(schema.usersTable.id, userId));
  } catch (err) {
    reportDatabaseFailure('masking legacy primary_pan', err);
  }
  return secured;
}

/** HMAC of the user's primary PAN, from memory or users.primary_pan_hash. */
export async function getPrimaryPanHash(userId: string): Promise<string | undefined> {
  const cached = registeredUsersStore.find((u) => u.id === userId);
  if (cached?.primaryPanHash) return cached.primaryPanHash;
  const activeDb = getActiveDb();
  if (!activeDb) return undefined;
  try {
    const rows = await activeDb
      .select({ primaryPan: schema.usersTable.primaryPan, primaryPanHash: schema.usersTable.primaryPanHash })
      .from(schema.usersTable)
      .where(eq(schema.usersTable.id, userId))
      .limit(1);
    const row = rows[0];
    if (!row) return undefined;
    if (row.primaryPanHash) return row.primaryPanHash;
    return (await secureLegacyPrimaryPan(userId, row.primaryPan)).primaryPanHash;
  } catch (err) {
    reportDatabaseFailure('reading primary_pan_hash', err);
    return undefined;
  }
}

/**
 * Demo accounts (including a demo admin) exist only outside production.
 * Their password is published in the test suite, so they must never be live in a
 * production deployment (audit H11). Production admins are not seeded from code.
 */
export function isDemoAccountsEnabled(): boolean {
  // Off in production; ALLOW_DEMO_ACCOUNTS=false also turns them off in development.
  return demoAccountsEnabled();
}

// Demo accounts (cryptographically hashed with PBKDF2-SHA512)
const DEMO_USER_RECORDS: RegisteredUserRecord[] = [
  {
    id: 'usr_admin_00',
    name: 'Security Admin',
    email: 'admin@ipolens.in',
    passwordHash: 'aa54538cd1b24c58d73cf56e567d3c5740cfd5e295756db865fd70e60783b1ea55d0fd62d3243e1b319f321dc5d75be552594702da9f3b4d29acac2833b2f747',
    passwordSalt: 'c3d4e5f6a1b20718293a4b5c6d7e8f901234567890abcdef1234567890abcdef',
    role: 'admin',
    investorCategory: 'Institutional',
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'usr_inst_01',
    name: 'Arjun Mehta',
    email: 'arjun.mehta@ipolens.in',
    passwordHash: '2f3360643609755e5f4ba23eace7d7bf3b0cfa3b3445af9e80c67819583884c9e5807853f71f585c6a5611ba0287bf2f2a20a12d43da5bf246330eff3fdf6e5c',
    passwordSalt: 'a1b2c3d4e5f60718293a4b5c6d7e8f901234567890abcdef1234567890abcdef',
    role: 'institutional',
    investorCategory: 'bNII',
    primaryPan: 'AAAPM1234F',
    panCount: 6,
    dematCount: 4,
    createdAt: '2025-01-15T00:00:00.000Z',
  },
  {
    id: 'usr_ret_02',
    name: 'Priya Sharma',
    email: 'priya.sharma@investor.in',
    passwordHash: 'ccb95c8298bb48538519a5b59b94235f9260d1f1eac5413a320ee86ffe06b8694705f6a4a5070fea9c9709ef9ce5f9ccc211436a2b0adbaf2d0be8cb210f1a30',
    passwordSalt: 'b2c3d4e5f6a10718293a4b5c6d7e8f901234567890abcdef1234567890abcdef',
    role: 'retail',
    investorCategory: 'Retail',
    primaryPan: 'ABFPS5678K',
    panCount: 3,
    dematCount: 2,
    createdAt: '2025-03-01T00:00:00.000Z',
  },
];

// In-memory test store: seeded with test fixtures only in automated tests (never in dev or prod).
export const registeredUsersStore: RegisteredUserRecord[] =
  process.env.NODE_ENV === 'test' && isDemoAccountsEnabled()
    ? DEMO_USER_RECORDS.map((u) => ({ ...u, ...securePrimaryPan(u.primaryPan) }))
    : [];

// One message for unknown email and wrong password, so sign-in does not reveal
// which emails have accounts (docs/security/AUDIT_2026-11-27.md, M2).
export const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password.';
let dummyCredential: { hash: string; salt: string } | null = null;
function getDummyCredential(): { hash: string; salt: string } {
  if (!dummyCredential) dummyCredential = hashPassword(crypto.randomBytes(16).toString('hex'));
  return dummyCredential;
}

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'passw0rd', 'p@ssw0rd', 'p@ssword',
  '123456', '1234567', '12345678', '123456789', '1234567890', '0123456789', 'qwerty', 'qwerty123', 'qwertyuiop',
  'abc123', 'abcd1234', 'iloveyou', 'admin', 'admin123', 'administrator', 'welcome', 'welcome1', 'welcome123',
  'letmein', 'monkey', 'dragon', 'sunshine', 'princess', 'football', 'baseball', 'superman', 'trustno1',
  'india123', 'india@123', 'bharat123', 'ipolens', 'ipolens123', 'changeme', 'default', 'secret', 'test1234',
]);

/** Returns a policy violation message, or null when the password is acceptable. */
export function passwordPolicyError(password: string, email?: string): string | null {
  if (!password || password.length < 10) return 'Password must be at least 10 characters long.';
  if (password.length > 128) return 'Password must be at most 128 characters long.';
  const normalized = password.toLowerCase().replace(/[^a-z0-9@]+$/g, '');
  if (COMMON_PASSWORDS.has(normalized) || COMMON_PASSWORDS.has(password.toLowerCase())) {
    return 'This password is too common. Choose a less predictable one.';
  }
  const local = (email || '').split('@')[0]?.toLowerCase();
  if (local && local.length >= 4 && password.toLowerCase().includes(local)) {
    return 'Password must not contain your email address.';
  }
  return null;
}

const INVESTOR_CATEGORIES: ReadonlySet<string> = new Set(['Retail', 'sNII', 'bNII', 'Institutional']);

/** Client-chosen category, restricted to known values (audit M5); unknown values become Retail. */
function normalizeInvestorCategory(value: unknown): User['investorCategory'] {
  return typeof value === 'string' && INVESTOR_CATEGORIES.has(value) ? (value as User['investorCategory']) : 'Retail';
}

export function validateSignInCredentials(creds: SignInCredentials): { valid: boolean; error?: string; user?: User } {
  const { email, password } = creds;
  if (!email || !email.trim()) {
    return { valid: false, error: 'Email address is required.' };
  }
  if (!password) {
    return { valid: false, error: 'Password is required.' };
  }

  const normalizedEmail = email.trim().toLowerCase();
  const existingUser = registeredUsersStore.find((u) => u.email.toLowerCase() === normalizedEmail);

  if (!existingUser) {
    // Same PBKDF2 cost as a real check so response time does not reveal the account.
    const dummy = getDummyCredential();
    verifyPassword(password.slice(0, 128), dummy.hash, dummy.salt);
    return { valid: false, error: INVALID_CREDENTIALS_MESSAGE };
  }

  // Cryptographic constant-time verification using salted PBKDF2-SHA512
  if (!existingUser.passwordSalt || !existingUser.passwordHash) {
    return { valid: false, error: 'Account credentials must be reset.' };
  }

  const passwordMatches = verifyPassword(password, existingUser.passwordHash, existingUser.passwordSalt);

  if (!passwordMatches) {
    return { valid: false, error: INVALID_CREDENTIALS_MESSAGE };
  }

  // Strip passwordHash and passwordSalt before returning
  return { valid: true, user: toPublicUser(existingUser) };
}

export function validateAndRegisterUser(creds: SignUpCredentials): { valid: boolean; error?: string; user?: User } {
  const { name, email, password, primaryPan, termsAccepted } = creds;
  const investorCategory = normalizeInvestorCategory(creds.investorCategory);

  if (!name || name.trim().length < 2) {
    return { valid: false, error: 'Full name must be at least 2 characters.' };
  }

  if (name.trim().length > 100) {
    return { valid: false, error: 'Full name must be at most 100 characters.' };
  }

  if (!email || !isValidEmail(email.trim())) {
    return { valid: false, error: 'Please enter a valid email address.' };
  }

  const passwordProblem = passwordPolicyError(password, email);
  if (passwordProblem) {
    return { valid: false, error: passwordProblem };
  }

  if (!termsAccepted) {
    return { valid: false, error: 'You must accept the terms of service and SEBI disclosures.' };
  }

  if (primaryPan && primaryPan.trim()) {
    if (!isValidPan(primaryPan.trim())) {
      return { valid: false, error: 'Invalid PAN format. PAN must be 10 characters (e.g. ABCDE1234F).' };
    }
  }

  const normalizedEmail = email.trim().toLowerCase();
  const existing = registeredUsersStore.find((u) => u.email.toLowerCase() === normalizedEmail);
  if (existing) {
    return { valid: false, error: 'An account with this email address already exists. Please sign in.' };
  }

  const role = investorCategory === 'Institutional' ? 'institutional' : investorCategory === 'bNII' || investorCategory === 'sNII' ? 'hni' : 'retail';

  // Securely hash password with cryptographically secure salt & PBKDF2 (100k rounds)
  const { hash, salt } = hashPassword(password);

  const newUser: RegisteredUserRecord = {
    id: `usr_${crypto.randomUUID()}`,
    name: name.trim(),
    email: normalizedEmail,
    passwordHash: hash,
    passwordSalt: salt,
    role,
    investorCategory: investorCategory || 'Retail',
    ...securePrimaryPan(primaryPan),
    panCount: primaryPan ? 1 : 0,
    dematCount: 0,
    createdAt: new Date().toISOString(),
  };

  registeredUsersStore.push(newUser);

  // Synchronize to PostgreSQL if configured
  const activeDb = getActiveDb();
  if (isPostgresConfigured && activeDb) {
    try {
      activeDb.insert(schema.usersTable).values({
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
        passwordHash: hash,
        salt,
        role: newUser.role,
        investorCategory: newUser.investorCategory || 'Retail',
        primaryPan: newUser.primaryPan,
        primaryPanHash: newUser.primaryPanHash,
        createdAt: new Date(newUser.createdAt),
      }).then(() => {}).catch((e: unknown) => console.warn('[AuthStore] Error syncing user to DB:', e));
    } catch (e) {
      console.warn('[AuthStore] Notice inserting user to DB:', e);
    }
  }

  return { valid: true, user: toPublicUser(newUser) };
}

export interface GoogleAuthResult {
  valid: boolean;
  error?: string;
  user?: User;
  statusCode?: number;
  /** True when this sign-in linked Google to a pre-existing account; its old sessions must be revoked. */
  linkedExistingAccount?: boolean;
}

export function registerOrLoginWithGoogle(googleData: GoogleAuthPayload): GoogleAuthResult {
  const { email, name, avatarUrl, googleId, hostedDomain, investorCategory, primaryPan } = googleData;

  if (!email || !isValidEmail(email.trim())) {
    return { valid: false, error: 'A valid Google account email is required.', statusCode: 400 };
  }

  const cleanSub = googleId?.trim() || undefined;
  const normalizedEmail = email.trim().toLowerCase();
  const existingUser = cleanSub
    ? registeredUsersStore.find((u) => u.googleSub === cleanSub) ??
      registeredUsersStore.find((u) => u.email.toLowerCase() === normalizedEmail)
    : registeredUsersStore.find((u) => u.email.toLowerCase() === normalizedEmail);

  if (existingUser) {
    let linkedExistingAccount = false;
    if (cleanSub) {
      if (existingUser.googleSub && existingUser.googleSub !== cleanSub) {
        return { valid: false, error: DIFFERENT_GOOGLE_ACCOUNT_ERROR, statusCode: 409 };
      }
      if (!existingUser.googleSub) {
        if (!canLinkGoogleToExistingAccount(normalizedEmail, hostedDomain)) {
          return { valid: false, error: UNVERIFIED_GOOGLE_LINK_ERROR, statusCode: 409 };
        }
        const { hash, salt } = hashPassword(crypto.randomBytes(32).toString('hex'));
        existingUser.googleSub = cleanSub;
        existingUser.passwordHash = hash;
        existingUser.passwordSalt = salt;
        linkedExistingAccount = true;
      }
    }
    if (avatarUrl && !existingUser.avatarUrl) {
      existingUser.avatarUrl = avatarUrl;
    }
    return { valid: true, user: toPublicUser(existingUser), linkedExistingAccount };
  }

  if (primaryPan && primaryPan.trim()) {
    if (!isValidPan(primaryPan.trim())) {
      return { valid: false, error: 'Invalid PAN format. PAN must be 10 characters (e.g. ABCDE1234F).' };
    }
  }

  const category = normalizeInvestorCategory(investorCategory);
  const role =
    category === 'Institutional'
      ? 'institutional'
      : category === 'bNII' || category === 'sNII'
      ? 'hni'
      : 'retail';

  const { hash, salt } = hashPassword(crypto.randomBytes(32).toString('hex'));

  const newUser: RegisteredUserRecord = {
    id: `usr_g_${crypto.randomUUID()}`,
    name: name?.trim() || email.split('@')[0],
    email: normalizedEmail,
    googleSub: cleanSub,
    avatarUrl: safeAvatarUrl(avatarUrl),
    passwordHash: hash,
    passwordSalt: salt,
    role,
    investorCategory: category,
    ...securePrimaryPan(primaryPan),
    panCount: primaryPan ? 1 : 0,
    dematCount: 0,
    createdAt: new Date().toISOString(),
  };

  registeredUsersStore.push(newUser);
  return { valid: true, user: toPublicUser(newUser) };
}

// ---------------------------------------------------------------------------
// Async database-first authentication & registration service (used by API routes)
// ---------------------------------------------------------------------------

function safeAvatarUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') return parsed.toString();
  } catch {
    // ignore malformed avatar URL
  }
  return undefined;
}

function roleForCategory(category: User['investorCategory']): User['role'] {
  if (category === 'Institutional') return 'institutional';
  if (category === 'bNII' || category === 'sNII') return 'hni';
  return 'retail';
}

async function countUserPans(activeDb: Database, userId: string): Promise<number | undefined> {
  try {
    const rows = await activeDb
      .select({ total: count() })
      .from(schema.familyPansTable)
      .where(eq(schema.familyPansTable.userId, userId));
    return Number(rows[0]?.total ?? 0);
  } catch (err) {
    reportDatabaseFailure('querying user PAN count from DB', err);
    return undefined;
  }
}

async function persistPrimaryPanProfile(
  activeDb: Pick<Database, 'insert'>,
  userId: string,
  holderName: string,
  rawPan: string
): Promise<void> {
  const clean = rawPan.trim().toUpperCase();
  if (!isRawPan(clean)) return;
  const panHash = hashPanForLookup(clean);
  const panEncrypted = encryptPan(clean);
  await activeDb.insert(schema.familyPansTable).values({
    id: `pan_${crypto.randomUUID()}`,
    userId,
    name: holderName,
    relationship: 'Self',
    pan: maskPan(clean),
    panEncrypted,
    panHash,
    broker: 'Primary Demat',
  });
}

async function dbRowToPublicUser(
  activeDb: Database,
  row: typeof schema.usersTable.$inferSelect
): Promise<User> {
  const { primaryPan } = row.primaryPanHash
    ? { primaryPan: row.primaryPan || undefined }
    : await secureLegacyPrimaryPan(row.id, row.primaryPan);
  const panCount = await countUserPans(activeDb, row.id);
  return toPublicUser({
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone || undefined,
    avatarUrl: row.avatarUrl || undefined,
    role: row.role as User['role'],
    investorCategory: normalizeInvestorCategory(row.investorCategory),
    primaryPan,
    panCount: panCount === undefined ? undefined : panCount > 0 ? panCount : primaryPan ? 1 : 0,
    dematCount: 0,
    createdAt: row.createdAt.toISOString(),
  });
}

export async function authenticateUserWithPassword(
  creds: SignInCredentials
): Promise<{ valid: boolean; error?: string; user?: User }> {
  const { email, password } = creds;
  if (!email || !email.trim()) {
    return { valid: false, error: 'Email address is required.' };
  }
  if (!password) {
    return { valid: false, error: 'Password is required.' };
  }

  const normalizedEmail = email.trim().toLowerCase();
  const activeDb = getActiveDb();

  if (activeDb) {
    const rows = await activeDb
      .select()
      .from(schema.usersTable)
      .where(eq(schema.usersTable.email, normalizedEmail))
      .limit(1);

    const row = rows[0];
    if (row) {
      if (!row.salt || !row.passwordHash) {
        return { valid: false, error: 'Account credentials must be reset.' };
      }
      const matches = verifyPassword(password, row.passwordHash, row.salt);
      if (!matches) {
        return { valid: false, error: INVALID_CREDENTIALS_MESSAGE };
      }
      return { valid: true, user: await dbRowToPublicUser(activeDb, row) };
    }

    // In tests, fall through to seeded test users if not inserted in DB yet.
    if (process.env.NODE_ENV !== 'test') {
      const dummy = getDummyCredential();
      verifyPassword(password.slice(0, 128), dummy.hash, dummy.salt);
      return { valid: false, error: INVALID_CREDENTIALS_MESSAGE };
    }
  }

  return validateSignInCredentials(creds);
}

export async function registerUserAccount(
  creds: SignUpCredentials
): Promise<{ valid: boolean; error?: string; statusCode?: number; user?: User }> {
  const { name, email, password, primaryPan, termsAccepted } = creds;
  const investorCategory = normalizeInvestorCategory(creds.investorCategory);

  if (!name || name.trim().length < 2) {
    return { valid: false, error: 'Full name must be at least 2 characters.', statusCode: 400 };
  }
  if (name.trim().length > 100) {
    return { valid: false, error: 'Full name must be at most 100 characters.', statusCode: 400 };
  }
  if (!email || !isValidEmail(email.trim())) {
    return { valid: false, error: 'Please enter a valid email address.', statusCode: 400 };
  }
  const passwordProblem = passwordPolicyError(password, email);
  if (passwordProblem) {
    return { valid: false, error: passwordProblem, statusCode: 400 };
  }
  if (!termsAccepted) {
    return { valid: false, error: 'You must accept the terms of service and SEBI disclosures.', statusCode: 400 };
  }
  if (primaryPan && primaryPan.trim() && !isValidPan(primaryPan.trim())) {
    return { valid: false, error: 'Invalid PAN format. PAN must be 10 characters (e.g. ABCDE1234F).', statusCode: 400 };
  }

  const normalizedEmail = email.trim().toLowerCase();
  const activeDb = getActiveDb();

  if (activeDb) {
    const existing = await activeDb
      .select({ id: schema.usersTable.id })
      .from(schema.usersTable)
      .where(eq(schema.usersTable.email, normalizedEmail))
      .limit(1);
    if (existing.length > 0) {
      return {
        valid: false,
        statusCode: 409,
        error: 'An account with this email address already exists. Please sign in.',
      };
    }

    const { hash, salt } = hashPassword(password);
    const secured = securePrimaryPan(primaryPan);
    const id = `usr_${crypto.randomUUID()}`;
    const role = roleForCategory(investorCategory);
    const now = new Date();

    let created: typeof schema.usersTable.$inferSelect;
    try {
      created = await activeDb.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(schema.usersTable)
          .values({
            id,
            name: name.trim(),
            email: normalizedEmail,
            passwordHash: hash,
            salt,
            role,
            investorCategory,
            primaryPan: secured.primaryPan ?? null,
            primaryPanHash: secured.primaryPanHash ?? null,
            termsAccepted: true,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        if (primaryPan && primaryPan.trim()) {
          await persistPrimaryPanProfile(tx, id, name.trim(), primaryPan);
        }

        return inserted;
      });
    } catch (err: unknown) {
      const code = (err as { code?: string; cause?: { code?: string } })?.code || (err as { cause?: { code?: string } })?.cause?.code;
      if (code === '23505') {
        return {
          valid: false,
          statusCode: 409,
          error: 'An account with this email address already exists. Please sign in.',
        };
      }
      throw err;
    }

    return { valid: true, user: await dbRowToPublicUser(activeDb, created) };
  }

  return validateAndRegisterUser(creds);
}

export async function authenticateOrRegisterGoogleUser(
  googleData: GoogleAuthPayload
): Promise<GoogleAuthResult> {
  const { email, name, avatarUrl, googleId, hostedDomain, investorCategory, primaryPan } = googleData;
  const cleanSub = googleId?.trim();
  if (!cleanSub) {
    return { valid: false, statusCode: 400, error: 'A verified Google account identifier is required.' };
  }
  if (!email || !isValidEmail(email.trim())) {
    return { valid: false, statusCode: 400, error: 'A valid Google account email is required.' };
  }
  if (primaryPan && primaryPan.trim() && !isValidPan(primaryPan.trim())) {
    return {
      valid: false,
      statusCode: 400,
      error: 'Invalid PAN format. PAN must be 10 characters (e.g. ABCDE1234F).',
    };
  }

  const normalizedEmail = email.trim().toLowerCase();
  const verifiedAvatar = safeAvatarUrl(avatarUrl);
  const mayLinkByEmail = canLinkGoogleToExistingAccount(normalizedEmail, hostedDomain);
  const activeDb = getActiveDb();
  /** Fields that link Google to an existing account and retire its unverified password. */
  const linkUpdates = () => {
    const { hash, salt } = hashPassword(crypto.randomBytes(32).toString('hex'));
    return { googleSub: cleanSub, passwordHash: hash, salt, updatedAt: new Date() };
  };

  if (activeDb) {
    const buildProfileUpdates = (existing: typeof schema.usersTable.$inferSelect) => {
      const updates: Partial<typeof schema.usersTable.$inferInsert> = { updatedAt: new Date() };
      if (verifiedAvatar && verifiedAvatar !== existing.avatarUrl) {
        updates.avatarUrl = verifiedAvatar;
      }
      if (name?.trim() && existing.name === existing.email.split('@')[0]) {
        updates.name = name.trim().slice(0, 100);
      }
      return updates;
    };

    // 1. Primary lookup by linked Google subject (`sub`).
    const subRows = await activeDb
      .select()
      .from(schema.usersTable)
      .where(eq(schema.usersTable.googleSub, cleanSub))
      .limit(1);

    if (subRows.length > 0) {
      const existing = subRows[0];
      const updates = buildProfileUpdates(existing);
      await activeDb.update(schema.usersTable).set(updates).where(eq(schema.usersTable.id, existing.id));
      const [refreshed] = await activeDb
        .select()
        .from(schema.usersTable)
        .where(eq(schema.usersTable.id, existing.id))
        .limit(1);
      return { valid: true, user: await dbRowToPublicUser(activeDb, refreshed) };
    }

    // 2. Email fallback links an unlinked account only when Google is authoritative for the address:
    //    a Google-owned mailbox (gmail.com) or a matching Google Workspace `hd` claim. Linking
    //    replaces the password, so a pre-registered (unverified) password cannot be kept.
    const emailRows = await activeDb
      .select()
      .from(schema.usersTable)
      .where(eq(schema.usersTable.email, normalizedEmail))
      .limit(1);

    if (emailRows.length > 0) {
      const existing = emailRows[0];
      if (existing.googleSub && existing.googleSub !== cleanSub) {
        return { valid: false, statusCode: 409, error: DIFFERENT_GOOGLE_ACCOUNT_ERROR };
      }
      if (!mayLinkByEmail) {
        return { valid: false, statusCode: 409, error: UNVERIFIED_GOOGLE_LINK_ERROR };
      }
      const updates = { ...buildProfileUpdates(existing), ...linkUpdates() };
      const linked = await activeDb
        .update(schema.usersTable)
        .set(updates)
        .where(and(eq(schema.usersTable.id, existing.id), isNull(schema.usersTable.googleSub)))
        .returning();
      if (linked.length === 0) {
        return { valid: false, statusCode: 409, error: DIFFERENT_GOOGLE_ACCOUNT_ERROR };
      }
      return { valid: true, user: await dbRowToPublicUser(activeDb, linked[0]), linkedExistingAccount: true };
    }

    const category = normalizeInvestorCategory(investorCategory);
    const role = roleForCategory(category);
    const { hash, salt } = hashPassword(crypto.randomBytes(32).toString('hex'));
    const secured = securePrimaryPan(primaryPan);
    const id = `usr_g_${crypto.randomUUID()}`;
    const displayName = (name?.trim() || normalizedEmail.split('@')[0]).slice(0, 100);
    const now = new Date();

    try {
      await activeDb.insert(schema.usersTable).values({
        id,
        name: displayName,
        email: normalizedEmail,
        googleSub: cleanSub,
        passwordHash: hash,
        salt,
        role,
        investorCategory: category,
        primaryPan: secured.primaryPan ?? null,
        primaryPanHash: secured.primaryPanHash ?? null,
        avatarUrl: verifiedAvatar ?? null,
        termsAccepted: true,
        createdAt: now,
        updatedAt: now,
      });
    } catch (err: unknown) {
      const code = (err as { code?: string; cause?: { code?: string } })?.code || (err as { cause?: { code?: string } })?.cause?.code;
      if (code === '23505') {
        const [raceBySub] = await activeDb
          .select()
          .from(schema.usersTable)
          .where(eq(schema.usersTable.googleSub, cleanSub))
          .limit(1);
        if (raceBySub) return { valid: true, user: await dbRowToPublicUser(activeDb, raceBySub) };

        const [raceByEmail] = await activeDb
          .select()
          .from(schema.usersTable)
          .where(eq(schema.usersTable.email, normalizedEmail))
          .limit(1);
        if (raceByEmail && !raceByEmail.googleSub && mayLinkByEmail) {
          const linked = await activeDb
            .update(schema.usersTable)
            .set(linkUpdates())
            .where(and(eq(schema.usersTable.id, raceByEmail.id), isNull(schema.usersTable.googleSub)))
            .returning();
          if (linked[0]) {
            return { valid: true, user: await dbRowToPublicUser(activeDb, linked[0]), linkedExistingAccount: true };
          }
        }
        return {
          valid: false,
          statusCode: 409,
          error: raceByEmail?.googleSub ? DIFFERENT_GOOGLE_ACCOUNT_ERROR : UNVERIFIED_GOOGLE_LINK_ERROR,
        };
      }
      throw err;
    }

    if (primaryPan && primaryPan.trim()) {
      await persistPrimaryPanProfile(activeDb, id, displayName, primaryPan);
    }

    const [created] = await activeDb
      .select()
      .from(schema.usersTable)
      .where(eq(schema.usersTable.id, id))
      .limit(1);

    return { valid: true, user: await dbRowToPublicUser(activeDb, created) };
  }

  return registerOrLoginWithGoogle({ ...googleData, googleId: cleanSub, avatarUrl: verifiedAvatar });
}

// ---------------------------------------------------------------------------
// Mobile number (SMS OTP) accounts
// ---------------------------------------------------------------------------

export const PHONE_IN_USE_ERROR = 'This mobile number is already linked to another IPOLENS account.';

export type PhoneSignInResult =
  | { status: 'ok'; user: User; created: boolean }
  | { status: 'needs_profile' }
  | { status: 'error'; error: string; statusCode: number };

/**
 * Signs in the account that owns a verified mobile number, or creates one when `profile`
 * is given. Callers must have verified an OTP for `phone` first.
 */
export async function signInOrRegisterWithPhone(
  phone: string,
  profile?: { name?: string; termsAccepted?: boolean; investorCategory?: unknown }
): Promise<PhoneSignInResult> {
  const activeDb = getActiveDb();

  if (activeDb) {
    const [existing] = await activeDb.select().from(schema.usersTable).where(eq(schema.usersTable.phone, phone)).limit(1);
    if (existing) return { status: 'ok', user: await dbRowToPublicUser(activeDb, existing), created: false };
  } else {
    const existing = registeredUsersStore.find((u) => u.phone === phone);
    if (existing) return { status: 'ok', user: toPublicUser(existing), created: false };
  }

  const name = profile?.name?.trim();
  if (!name) return { status: 'needs_profile' };
  if (name.length < 2 || name.length > 100) {
    return { status: 'error', statusCode: 400, error: 'Full name must be 2 to 100 characters.' };
  }
  if (!profile?.termsAccepted) {
    return { status: 'error', statusCode: 400, error: 'You must accept the terms of service and SEBI disclosures.' };
  }

  const category = normalizeInvestorCategory(profile.investorCategory);
  const role = roleForCategory(category);
  // No password for SMS accounts: an unguessable random one keeps password sign-in closed.
  const { hash, salt } = hashPassword(crypto.randomBytes(32).toString('hex'));
  const id = `usr_p_${crypto.randomUUID()}`;
  const email = phoneAccountEmail(phone);
  const now = new Date();

  if (activeDb) {
    try {
      const [created] = await activeDb
        .insert(schema.usersTable)
        .values({
          id,
          name,
          email,
          phone,
          passwordHash: hash,
          salt,
          role,
          investorCategory: category,
          termsAccepted: true,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return { status: 'ok', user: await dbRowToPublicUser(activeDb, created), created: true };
    } catch (err: unknown) {
      const code = (err as { code?: string; cause?: { code?: string } })?.code || (err as { cause?: { code?: string } })?.cause?.code;
      if (code === '23505') {
        // Created by a parallel request for the same number.
        const [raced] = await activeDb.select().from(schema.usersTable).where(eq(schema.usersTable.phone, phone)).limit(1);
        if (raced) return { status: 'ok', user: await dbRowToPublicUser(activeDb, raced), created: false };
      }
      throw err;
    }
  }

  const record: RegisteredUserRecord = {
    id,
    name,
    email,
    phone,
    passwordHash: hash,
    passwordSalt: salt,
    role,
    investorCategory: category,
    panCount: 0,
    dematCount: 0,
    createdAt: now.toISOString(),
  };
  registeredUsersStore.push(record);
  return { status: 'ok', user: toPublicUser(record), created: true };
}

/** Attaches a verified mobile number to a signed-in account, so it can sign in by OTP too. */
export async function linkPhoneToUser(
  userId: string,
  phone: string
): Promise<{ valid: true; user: User } | { valid: false; error: string; statusCode: number }> {
  const activeDb = getActiveDb();
  if (activeDb) {
    const [owner] = await activeDb
      .select({ id: schema.usersTable.id })
      .from(schema.usersTable)
      .where(eq(schema.usersTable.phone, phone))
      .limit(1);
    if (owner && owner.id !== userId) return { valid: false, statusCode: 409, error: PHONE_IN_USE_ERROR };
    try {
      const [updated] = await activeDb
        .update(schema.usersTable)
        .set({ phone, updatedAt: new Date() })
        .where(eq(schema.usersTable.id, userId))
        .returning();
      if (!updated) return { valid: false, statusCode: 404, error: 'Account not found.' };
      return { valid: true, user: await dbRowToPublicUser(activeDb, updated) };
    } catch (err: unknown) {
      const code = (err as { code?: string; cause?: { code?: string } })?.code || (err as { cause?: { code?: string } })?.cause?.code;
      if (code === '23505') return { valid: false, statusCode: 409, error: PHONE_IN_USE_ERROR };
      throw err;
    }
  }

  const owner = registeredUsersStore.find((u) => u.phone === phone);
  if (owner && owner.id !== userId) return { valid: false, statusCode: 409, error: PHONE_IN_USE_ERROR };
  const record = registeredUsersStore.find((u) => u.id === userId);
  if (!record) return { valid: false, statusCode: 404, error: 'Account not found.' };
  record.phone = phone;
  return { valid: true, user: toPublicUser(record) };
}
