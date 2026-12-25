import crypto from 'crypto';
import type { NextResponse } from 'next/server';
import { getDatabaseEpoch, getDb, isDatabaseConfigured, reportDatabaseFailure, schema, type Database } from '@/db';
import { count, eq, and, gt, inArray, lt, ne } from 'drizzle-orm';
import { registeredUsersStore, secureLegacyPrimaryPan, toPublicUser } from '@/services/authStore';
import { User } from '@/types/auth';

function getSessionDb(): Database | null {
  if (!isDatabaseConfigured()) return null;
  try {
    return getDb();
  } catch (err) {
    reportDatabaseFailure('accessing session DB', err);
    return null;
  }
}

/**
 * Enterprise Session & Route Security Service
 * Issues cryptographically random session tokens stored in DB / memory,
 * validated from the HttpOnly `ipolens_session` cookie only (audit M9: no Bearer
 * sessions and no token in response bodies, so scripts can never hold one).
 */

export interface ActiveSession {
  token: string;
  userId: string;
  expiresAt: Date;
  createdAt: Date;
  /** Last request made with this session (idle timeout). */
  lastSeenAt: Date;
  /** When this cache entry was last confirmed against the database. */
  checkedAt?: number;
  /** When last_seen_at was last written to the database. */
  lastSeenPersistedAt?: number;
}

/** In database mode, cached sessions are re-checked this often, so a sign-out on
 *  another instance takes effect within a minute (audit L4). */
const SESSION_RECHECK_MS = 60 * 1000;

/** Sessions unused for this long are revoked, whatever their absolute expiry (audit L4). */
export const SESSION_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000;

/** last_seen_at is written at most this often per session, to keep request overhead low. */
const LAST_SEEN_WRITE_INTERVAL_MS = 5 * 60 * 1000;

// In-memory sessions store fallback (reset whenever the active DB override/handle changes)
let inMemorySessions = new Map<string, ActiveSession>();
let cachedDbEpoch = getDatabaseEpoch();
let cachedDbHandle: Database | null = null;

function syncSessionCache(activeDb: Database | null): void {
  const epoch = getDatabaseEpoch();
  if (epoch !== cachedDbEpoch) {
    inMemorySessions = new Map();
    cachedDbEpoch = epoch;
    cachedDbHandle = activeDb;
    return;
  }
  if (activeDb !== null && activeDb !== cachedDbHandle) {
    inMemorySessions = new Map();
    cachedDbHandle = activeDb;
  }
}

const TOKEN_PREFIX = 'sess_';

/**
 * Database id for a session token. Only the hash is stored, so a leaked table or backup does not
 * hand out live sessions.
 */
export function sessionRowId(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Ids a token may be stored under: its hash, or the token itself for rows written before hashing
 * (those expire within 30 days). Callers must check TOKEN_PREFIX first: a stored hash never has
 * it, so presenting a leaked hash as a cookie can not match its own row.
 */
function sessionRowIds(token: string): string[] {
  return [sessionRowId(token), token];
}

const SESSION_DURATION_STANDARD_MS = 24 * 60 * 60 * 1000; // 1 day
const SESSION_DURATION_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

/**
 * Create a new user session
 */
export async function createSession(
  userId: string,
  rememberMe: boolean = false
): Promise<{ token: string; expiresAt: Date }> {
  const token = `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('hex')}`;
  const duration = rememberMe ? SESSION_DURATION_REMEMBER_MS : SESSION_DURATION_STANDARD_MS;
  const expiresAt = new Date(Date.now() + duration);
  const createdAt = new Date();

  // Save to PostgreSQL if configured
  const activeDb = getSessionDb();
  syncSessionCache(activeDb);
  if (activeDb) {
    try {
      await activeDb.insert(schema.sessionsTable).values({
        id: sessionRowId(token),
        userId,
        expiresAt,
        createdAt,
        lastSeenAt: createdAt,
      });
    } catch (err) {
      reportDatabaseFailure('saving session to DB', err);
      throw err;
    }
  }

  // Always keep in-memory cache synchronized
  inMemorySessions.set(token, {
    token,
    userId,
    expiresAt,
    createdAt,
    lastSeenAt: createdAt,
    checkedAt: Date.now(),
    lastSeenPersistedAt: Date.now(),
  });

  return { token, expiresAt };
}

function isIdle(lastSeenAt: Date, now: number): boolean {
  return now - lastSeenAt.getTime() > SESSION_IDLE_TIMEOUT_MS;
}

/** Records activity in memory and, at most every few minutes, in the database. */
function touchSession(session: ActiveSession, now: number): void {
  session.lastSeenAt = new Date(now);
  const activeDb = getSessionDb();
  if (!activeDb) return;
  if (session.lastSeenPersistedAt && now - session.lastSeenPersistedAt < LAST_SEEN_WRITE_INTERVAL_MS) return;
  session.lastSeenPersistedAt = now;
  activeDb
    .update(schema.sessionsTable)
    .set({ lastSeenAt: session.lastSeenAt })
    .where(inArray(schema.sessionsTable.id, sessionRowIds(session.token)))
    .catch((err: unknown) => reportDatabaseFailure('updating session last_seen_at', err));
}

/**
 * Validate a session token and return the associated userId.
 * Rejects expired sessions and sessions idle for longer than SESSION_IDLE_TIMEOUT_MS.
 */
export async function validateSession(token: string): Promise<string | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const now = Date.now();
  const activeDb = getSessionDb();
  syncSessionCache(activeDb);

  // Check in-memory cache first
  const cached = inMemorySessions.get(token);
  if (cached) {
    if (cached.expiresAt.getTime() <= now || isIdle(cached.lastSeenAt, now)) {
      await destroySession(token);
      return null;
    }
    const fresh = !cached.checkedAt || now - cached.checkedAt < SESSION_RECHECK_MS;
    if (fresh || !activeDb) {
      touchSession(cached, now);
      return cached.userId;
    }
  }

  // Check database if configured
  if (activeDb) {
    try {
      const rows = await activeDb
        .select()
        .from(schema.sessionsTable)
        .where(
          and(
            inArray(schema.sessionsTable.id, sessionRowIds(token)),
            gt(schema.sessionsTable.expiresAt, new Date(now))
          )
        )
        .limit(1);

      if (rows.length > 0) {
        const row = rows[0];
        // Another instance may have seen more recent activity than this cache.
        const lastSeenAt =
          cached && cached.lastSeenAt.getTime() > row.lastSeenAt.getTime() ? cached.lastSeenAt : row.lastSeenAt;
        if (isIdle(lastSeenAt, now)) {
          await destroySession(token);
          return null;
        }
        const session: ActiveSession = {
          token,
          userId: row.userId,
          expiresAt: row.expiresAt,
          createdAt: row.createdAt,
          lastSeenAt,
          checkedAt: now,
          lastSeenPersistedAt: cached?.lastSeenPersistedAt ?? row.lastSeenAt.getTime(),
        };
        inMemorySessions.set(token, session);
        touchSession(session, now);
        return row.userId;
      }
      // Revoked or expired in the database (e.g. signed out on another instance).
      inMemorySessions.delete(token);
      return null;
    } catch (err) {
      reportDatabaseFailure('querying session from DB', err);
      // Database unreachable: keep honouring a still-valid cached session.
      if (cached) {
        touchSession(cached, now);
        return cached.userId;
      }
    }
  }

  return null;
}

/**
 * Invalidate / destroy a session
 */
export async function destroySession(token: string): Promise<boolean> {
  if (!token.startsWith(TOKEN_PREFIX)) return true;
  const activeDb = getSessionDb();
  syncSessionCache(activeDb);
  inMemorySessions.delete(token);

  if (activeDb) {
    try {
      await activeDb.delete(schema.sessionsTable).where(inArray(schema.sessionsTable.id, sessionRowIds(token)));
      return true;
    } catch (err) {
      reportDatabaseFailure('deleting session from DB', err);
    }
  }
  return true;
}

/**
 * Revoke every session belonging to a user (e.g. after their credentials change).
 * Other instances drop their cached copies within SESSION_RECHECK_MS.
 */
export async function destroyAllSessionsForUser(userId: string): Promise<void> {
  const activeDb = getSessionDb();
  syncSessionCache(activeDb);
  for (const [token, session] of inMemorySessions) {
    if (session.userId === userId) inMemorySessions.delete(token);
  }
  if (activeDb) {
    try {
      await activeDb.delete(schema.sessionsTable).where(eq(schema.sessionsTable.userId, userId));
    } catch (err) {
      reportDatabaseFailure('revoking user sessions in DB', err);
      throw err;
    }
  }
}

/** Signs the user out everywhere except the session making this request. */
export async function destroyOtherSessionsForUser(userId: string, keepToken: string): Promise<void> {
  const activeDb = getSessionDb();
  syncSessionCache(activeDb);
  for (const [token, session] of inMemorySessions) {
    if (session.userId === userId && token !== keepToken) inMemorySessions.delete(token);
  }
  if (!activeDb) return;
  await activeDb.delete(schema.sessionsTable).where(
    and(
      eq(schema.sessionsTable.userId, userId),
      ne(schema.sessionsTable.id, sessionRowId(keepToken)),
      ne(schema.sessionsTable.id, keepToken)
    )
  );
}

/** Housekeeping (daily cron): expired and idle sessions are already refused, this removes their rows. */
export async function deleteExpiredSessions(now = Date.now()): Promise<number> {
  const db = getDb();
  const expired = await db
    .delete(schema.sessionsTable)
    .where(lt(schema.sessionsTable.expiresAt, new Date(now)))
    .returning({ id: schema.sessionsTable.id });
  return expired.length;
}

/** Sets the session cookie on a sign-in response. */
export function setSessionCookie(response: NextResponse, token: string, expiresAt: Date): void {
  response.cookies.set('ipolens_session', token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: Math.floor((expiresAt.getTime() - Date.now()) / 1000),
  });
}

/** A sign-in this recent (password or Google) counts as proof of identity for app-lock resets. */
export const FRESH_SIGN_IN_MS = 10 * 60 * 1000;

/**
 * True when the request's session was created within FRESH_SIGN_IN_MS. Call after
 * getAuthenticatedUser(), which validates the session and caches it.
 */
export async function isFreshSession(request: Request, now = Date.now()): Promise<boolean> {
  const token = extractTokenFromRequest(request);
  if (!token) return false;
  let createdAt = inMemorySessions.get(token)?.createdAt;
  if (!createdAt) {
    const activeDb = getSessionDb();
    if (activeDb) {
      try {
        const [row] = await activeDb
          .select({ createdAt: schema.sessionsTable.createdAt })
          .from(schema.sessionsTable)
          .where(inArray(schema.sessionsTable.id, sessionRowIds(token)))
          .limit(1);
        createdAt = row?.createdAt;
      } catch (err) {
        reportDatabaseFailure('reading session age', err);
      }
    }
  }
  return !!createdAt && now - createdAt.getTime() >= 0 && now - createdAt.getTime() < FRESH_SIGN_IN_MS;
}

/**
 * Extract the session token from the HttpOnly session cookie.
 */
export function extractTokenFromRequest(request: Request): string | null {
  const cookieHeader = request.headers.get('cookie') || '';
  const match = cookieHeader.match(/(?:^|;\s*)ipolens_session=([^;]+)/);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Standard 401 response for routes that require a signed-in user.
 */
export function unauthorizedResponse(): Response {
  return new Response(
    JSON.stringify({ success: false, error: 'Authentication required. Please sign in.' }),
    { status: 401, headers: { 'Content-Type': 'application/json' } }
  );
}

/**
 * Resolves the authenticated user from the incoming request.
 * Returns null when no valid session is present. Routes holding per-user data
 * must reject null with unauthorizedResponse() rather than use a shared bucket.
 */
export async function getAuthenticatedUser(request: Request): Promise<User | null> {
  const token = extractTokenFromRequest(request);
  if (!token) return null;

  const userId = await validateSession(token);
  if (!userId) return null;

  const activeDb = getSessionDb();
  if (activeDb) {
    try {
      const rows = await activeDb
        .select()
        .from(schema.usersTable)
        .where(eq(schema.usersTable.id, userId))
        .limit(1);

      if (rows.length > 0) {
        const r = rows[0];
        const { primaryPan } = r.primaryPanHash
          ? { primaryPan: r.primaryPan || undefined }
          : await secureLegacyPrimaryPan(r.id, r.primaryPan);
        let resolvedPanCount: number | undefined;
        try {
          const panRows = await activeDb
            .select({ total: count() })
            .from(schema.familyPansTable)
            .where(eq(schema.familyPansTable.userId, r.id));
          const panCount = Number(panRows[0]?.total ?? 0);
          resolvedPanCount = panCount > 0 ? panCount : primaryPan ? 1 : 0;
        } catch (err) {
          reportDatabaseFailure('querying user PAN count from DB', err);
          resolvedPanCount = undefined;
        }
        return toPublicUser({
          id: r.id,
          name: r.name,
          email: r.email,
          role: r.role as User['role'],
          investorCategory: r.investorCategory as User['investorCategory'],
          primaryPan,
          panCount: resolvedPanCount,
          avatarUrl: r.avatarUrl || undefined,
          createdAt: r.createdAt.toISOString(),
        });
      }
    } catch (err) {
      reportDatabaseFailure('querying user profile from DB', err);
    }
  }

  // Fallback for unit-test accounts seeded only in memory.
  const user = registeredUsersStore.find((u) => u.id === userId);
  if (user) {
    return toPublicUser(user);
  }

  return null;
}
