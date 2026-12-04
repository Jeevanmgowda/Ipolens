import { sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';
import { databaseConnectionHint } from './connectionHint';

/**
 * PostgreSQL Database Connection with Drizzle ORM
 * Compatible with Supabase, Neon, AWS RDS, and self-hosted PostgreSQL.
 * Seamlessly provides fallback when running in standalone / test mode without DATABASE_URL.
 */

let connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';

// If password contains raw '@' symbols before the host, URL-encode the password
if (connectionString && connectionString.startsWith('postgres')) {
  const atMatches = connectionString.match(/@/g);
  if (atMatches && atMatches.length > 1) {
    const lastAtIndex = connectionString.lastIndexOf('@');
    const protoEnd = connectionString.indexOf('://') + 3;
    const firstColonIndex = connectionString.indexOf(':', protoEnd);
    if (firstColonIndex > -1 && lastAtIndex > firstColonIndex) {
      const userPart = connectionString.slice(0, firstColonIndex + 1);
      const passwordPart = connectionString.slice(firstColonIndex + 1, lastAtIndex);
      const hostPart = connectionString.slice(lastAtIndex);
      connectionString = userPart + encodeURIComponent(passwordPart) + hostPart;
    }
  }
}

export const isPostgresConfigured = Boolean(
  connectionString && connectionString.startsWith('postgres')
);

let dbClient: ReturnType<typeof drizzle<typeof schema>> | null = null;
let sqlConnection: ReturnType<typeof postgres> | null = null;

let isDbCircuitOpen = false;
let dbCircuitCooldownUntil = 0;
let lastDbWarningTime = 0;
let recentNetworkFailures: number[] = [];
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_WINDOW_MS = 30_000;
const CIRCUIT_COOLDOWN_MS = 15_000;

export function isDatabaseActive(): boolean {
  if (!isPostgresConfigured || dbClient === null) return false;
  if (isDbCircuitOpen) {
    if (Date.now() < dbCircuitCooldownUntil) return false;
    isDbCircuitOpen = false;
  }
  return true;
}

type DbErrorLike = { code?: string; message?: string; cause?: { code?: string } } | null | undefined;

export function reportDatabaseFailure(operation: string, error: unknown): void {
  const err = error as DbErrorLike;
  const isNetworkTimeout =
    err?.code === 'CONNECT_TIMEOUT' ||
    err?.code === 'ETIMEDOUT' ||
    err?.code === 'ENOTFOUND' ||
    err?.code === 'ECONNREFUSED' ||
    err?.cause?.code === 'CONNECT_TIMEOUT' ||
    err?.cause?.code === 'ENOTFOUND' ||
    err?.cause?.code === 'ECONNREFUSED' ||
    err?.cause?.code === 'ETIMEDOUT' ||
    err?.message?.includes('CONNECT_TIMEOUT') ||
    err?.message?.includes('ENOTFOUND') ||
    err?.message?.includes('ETIMEDOUT');

  if (isNetworkTimeout) {
    // One slow connect (e.g. a cold TLS handshake to the pooler) must not take every IPO
    // endpoint down: open the breaker only after repeated failures, and only briefly.
    const now = Date.now();
    recentNetworkFailures = recentNetworkFailures.filter((t) => now - t < CIRCUIT_WINDOW_MS);
    recentNetworkFailures.push(now);
    if (recentNetworkFailures.length < CIRCUIT_FAILURE_THRESHOLD) return;

    isDbCircuitOpen = true;
    dbCircuitCooldownUntil = now + CIRCUIT_COOLDOWN_MS;
    recentNetworkFailures = [];
    if (now - lastDbWarningTime > 60_000) {
      const hint = databaseConnectionHint(connectionString);
      console.warn(
        `[Database] PostgreSQL connection unreachable (${err?.cause?.code || err?.code || 'TIMEOUT'}). Pausing database access for ${CIRCUIT_COOLDOWN_MS / 1000}s.` +
          (hint ? `\n[Database] Hint: ${hint}` : '')
      );
      lastDbWarningTime = now;
    }
  } else {
    console.warn(`[Database] ${operation} notice:`, err?.message || err);
  }
}

const globalForDb = globalThis as unknown as {
  __ipolensSql?: ReturnType<typeof postgres>;
  __ipolensDb?: ReturnType<typeof drizzle<typeof schema>>;
};

if (isPostgresConfigured) {
  try {
    if (globalForDb.__ipolensSql && globalForDb.__ipolensDb) {
      sqlConnection = globalForDb.__ipolensSql;
      dbClient = globalForDb.__ipolensDb;
    } else {
      sqlConnection = postgres(connectionString, {
        max: 5,
        idle_timeout: 20,
        connect_timeout: 10,
        prepare: false, // Recommended for Supabase / Neon connection pooler (PgBouncer)
      });
      dbClient = drizzle(sqlConnection, { schema });
      globalForDb.__ipolensSql = sqlConnection;
      globalForDb.__ipolensDb = dbClient;
      console.log('[Database] PostgreSQL connection pool initialized with Drizzle ORM.');
    }
  } catch (error) {
    console.warn('[Database] Notice: PostgreSQL connection initialization warning:', error);
  }
}

export const db = dbClient;
export { schema };

// ---------------------------------------------------------------------------
// Strict accessor for Supabase-backed features (IPO ingestion, DRHP, allotment).
// Unlike `db`, it throws instead of silently falling back to in-memory data.
// ---------------------------------------------------------------------------
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

export class DatabaseUnavailableError extends Error {
  constructor(message = 'Database is not reachable. Check DATABASE_URL (Supabase Postgres).') {
    super(message);
    this.name = 'DatabaseUnavailableError';
  }
}

let testOverride: Database | null = null;
let databaseEpoch = 0;

export function getDb(): Database {
  if (testOverride) return testOverride;
  if (!dbClient || !isDatabaseActive()) throw new DatabaseUnavailableError();
  return dbClient as unknown as Database;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(testOverride) || isPostgresConfigured;
}

/** Monotonic counter incremented whenever `setDatabaseForTesting` switches DB handles. */
export function getDatabaseEpoch(): number {
  return databaseEpoch;
}

/** Test-only: route getDb() to the given database (e.g. PGlite). */
export function setDatabaseForTesting(database: Database | null): void {
  if (database !== testOverride) {
    databaseEpoch++;
  }
  testOverride = database;
}

/**
 * Executes a lightweight `select 1` readiness probe that cancels the underlying
 * `postgres.js` query when `signal` aborts so timed-out probes do not accumulate.
 */
export async function pingDatabase(signal?: AbortSignal): Promise<unknown> {
  if (testOverride) {
    if (signal?.aborted) throw new Error('Database readiness probe aborted');
    return testOverride.execute(sql`select 1`);
  }
  if (!dbClient || !sqlConnection || !isDatabaseActive()) {
    throw new DatabaseUnavailableError();
  }
  if (signal?.aborted) {
    throw new Error('Database readiness probe aborted');
  }
  const query = sqlConnection`select 1`;
  const onAbort = () => {
    Promise.resolve(query.cancel()).catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await query;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
