import crypto from 'crypto';
import { db, isPostgresConfigured, isDatabaseActive, reportDatabaseFailure, schema, getDb, isDatabaseConfigured, type Database } from '@/db';
import { eq, desc, and, or, ne, inArray, isNull, count, sql } from 'drizzle-orm';
import { FamilyPanProfile, IpoApplication } from '@/types/pan';
import { HoldingItem } from '@/types/portfolio';
import { getUserPansStore } from '@/app/api/pans/route';
import { getApplicationsStore, updateApplicationStatus as updateMemoryAppStatus } from '@/app/api/applications/route';
import { decryptPan, encryptPan, hashPanForLookup, isRawPan, maskPan } from '@/lib/security/panEncryption';

/**
 * Unified Database Repository Service
 * Dual-mode persistence: Uses PostgreSQL via Drizzle ORM when DATABASE_URL is configured,
 * with seamless zero-crash in-memory synchronization for development and testing.
 */

// Memory watchlist fallback
const inMemoryWatchlist = new Map<string, Array<{ id: string; symbol: string; companyName: string; addedAt: string }>>();
// Memory notifications fallback
type NotificationRow = typeof schema.notificationsTable.$inferSelect;
const inMemoryNotifications = new Map<string, NotificationRow[]>();
// Memory holdings fallback with per-user isolation
const inMemoryHoldings = new Map<string, HoldingItem[]>();

function handleDbError(operation: string, err: unknown): void {
  reportDatabaseFailure(operation, err);
}

/**
 * Database handle for the PAN and holdings methods: the live pool when it is reachable,
 * the PGlite override in tests, otherwise null (in-memory fallback for local dev).
 */
function repoDb(): Database | null {
  if (!isDatabaseConfigured()) return null;
  try {
    return getDb();
  } catch {
    return null;
  }
}

/**
 * Database handle for records the user must be able to trust (applications, watchlist, erasure).
 * Null only when no database is configured at all (local development). When one is configured but
 * unreachable this throws, so a request fails visibly instead of being "saved" in memory.
 */
function userDataDb(): Database | null {
  return isDatabaseConfigured() ? getDb() : null;
}

/** A database or an open transaction. */
type Executor = Pick<Database, 'select' | 'insert' | 'update' | 'delete' | 'execute'>;

/** importedFromBroker value written by PnlService for allotted IPO shares. */
const IPO_SYNC_SOURCE = 'IPO allotment';
/** Rows per INSERT; 11 columns each stays far below Postgres' 65,535 bind-parameter limit. */
const INSERT_BATCH_SIZE = 500;

/** Primary keys are global, so the per-security id is scoped by user (and kept within varchar(64)). */
function holdingStorageId(userId: string, securityKey: string): string {
  return `hold_${crypto.createHash('sha256').update(`${userId}\u0000${securityKey}`).digest('hex').slice(0, 40)}`;
}

function rowToHolding(r: typeof schema.portfolioHoldingsTable.$inferSelect): HoldingItem {
  const qty = Number(r.quantity);
  const avgPrice = Number(r.averageBuyPrice);
  const curPrice = Number(r.currentPrice);
  const investedVal = Math.round(qty * avgPrice * 100) / 100;
  const currentVal = Math.round(qty * curPrice * 100) / 100;
  const pnl = Math.round((currentVal - investedVal) * 100) / 100;
  const pnlPct = investedVal > 0 ? Math.round(((currentVal - investedVal) / investedVal) * 10000) / 100 : 0;
  return {
    id: r.id,
    symbol: r.symbol,
    isin: r.isin,
    companyName: r.companyName,
    quantity: qty,
    averageBuyPrice: avgPrice,
    currentPrice: curPrice,
    investedValue: investedVal,
    currentValue: currentVal,
    unrealizedPnl: pnl,
    unrealizedPnlPercent: pnlPct,
    isIpoAllotment: Boolean(r.isIpoAllotment),
    importedFromBroker: r.importedFromBroker || undefined,
    lastUpdated: r.updatedAt ? r.updatedAt.toISOString() : new Date().toISOString(),
  };
}

export class DbRepositoryService {
  /**
   * Status check for PostgreSQL persistence
   */
  static isDatabaseActive(): boolean {
    return isDatabaseActive();
  }

  // ==========================================
  // 1. Family PAN Profiles (with AES-256-GCM Encryption & Masking)
  // ==========================================

  static async getPans(userId: string): Promise<FamilyPanProfile[]> {
    const database = repoDb();
    if (database) {
      try {
        const rows = await database
          .select()
          .from(schema.familyPansTable)
          .where(eq(schema.familyPansTable.userId, userId))
          .orderBy(desc(schema.familyPansTable.createdAt));

        return rows.map((r) => ({
          id: r.id,
          name: r.name,
          relationship: r.relationship as FamilyPanProfile['relationship'],
          pan: r.pan, // Masked PAN for security
          broker: r.broker,
          dematId: r.dematId || undefined,
          bankUpi: r.bankUpi || undefined,
          createdAt: r.createdAt ? r.createdAt.toISOString() : new Date().toISOString(),
        }));
      } catch (err) {
        handleDbError('querying family_pans', err);
      }
    }

    // Strip server-only fields before profiles leave the repository.
    return getUserPansStore()
      .filter((p) => p.userId === userId)
      .map(({ panHash: _hash, panEncrypted: _enc, userId: _owner, ...publicProfile }) => publicProfile);
  }

  /**
   * Decrypts the full PAN of one of the user's own family profiles, for an explicit
   * reveal in the UI. Null when the profile is not theirs, does not exist, or has no
   * stored ciphertext (e.g. rows saved before encryption, or a failed decrypt).
   */
  static async revealPan(userId: string, id: string): Promise<string | null> {
    let payload: string | null | undefined;
    const database = repoDb();
    if (database) {
      try {
        const rows = await database
          .select({ panEncrypted: schema.familyPansTable.panEncrypted })
          .from(schema.familyPansTable)
          .where(and(eq(schema.familyPansTable.id, id), eq(schema.familyPansTable.userId, userId)))
          .limit(1);
        payload = rows[0]?.panEncrypted;
      } catch (err) {
        handleDbError('revealing family_pan', err);
        return null;
      }
    } else {
      payload = getUserPansStore().find((p) => p.id === id && p.userId === userId)?.panEncrypted;
    }
    if (!payload) return null;
    const pan = decryptPan(payload);
    return isRawPan(pan) ? pan : null;
  }

  /**
   * True when `rawPan` is one of this user's saved family PANs, compared by keyed
   * hash (family_pans.pan_hash, indexed with user_id). Rows saved before the hash
   * column existed are checked by decrypting pan_encrypted and get their hash
   * backfilled on a match; only those legacy rows are ever loaded.
   */
  static async userOwnsFamilyPan(userId: string, rawPan: string, executor?: Executor): Promise<boolean> {
    const clean = rawPan.trim().toUpperCase();
    const wanted = hashPanForLookup(clean);
    const database = executor ?? repoDb();
    if (database) {
      try {
        const T = schema.familyPansTable;
        const hit = await database
          .select({ id: T.id })
          .from(T)
          .where(and(eq(T.userId, userId), eq(T.panHash, wanted)))
          .limit(1);
        if (hit.length > 0) return true;

        const legacyRows = await database
          .select({ id: T.id, panEncrypted: T.panEncrypted })
          .from(T)
          .where(and(eq(T.userId, userId), isNull(T.panHash)));
        const legacy = legacyRows.find((r) => r.panEncrypted && decryptPan(r.panEncrypted) === clean);
        if (legacy) {
          await database
            .update(T)
            .set({ panHash: wanted })
            .where(and(eq(T.id, legacy.id), eq(T.userId, userId)));
          return true;
        }
        return false;
      } catch (err) {
        handleDbError('checking family_pans ownership', err);
        if (executor) throw err;
      }
    }
    return getUserPansStore().some((p) => p.userId === userId && p.panHash === wanted);
  }

  /**
   * Saves a PAN profile unless this user already has the same PAN. The check and the
   * insert run in one transaction under a per-user advisory lock, so two concurrent
   * requests for the same PAN cannot both pass the duplicate check.
   * Returns null for a duplicate. Throws when the database write fails.
   */
  static async createPanIfAbsent(
    profile: FamilyPanProfile,
    userId: string,
    rawPan: string
  ): Promise<FamilyPanProfile | null> {
    const database = repoDb();
    if (database) {
      try {
        return await database.transaction(async (tx) => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`family_pans:${userId}`}))`);
          if (await this.userOwnsFamilyPan(userId, rawPan, tx)) return null;
          return this.savePan(profile, userId, rawPan, tx);
        });
      } catch (err) {
        handleDbError('creating family_pan', err);
        throw err;
      }
    }
    // In-memory path: no await between the check and the push, so it is atomic.
    if (await this.userOwnsFamilyPan(userId, rawPan)) return null;
    return this.savePan(profile, userId, rawPan);
  }

  static async savePan(
    profile: FamilyPanProfile,
    userId: string,
    rawPan?: string,
    executor?: Executor
  ): Promise<FamilyPanProfile> {
    const rawToEncrypt = rawPan || profile.pan;
    const encrypted = rawToEncrypt && rawToEncrypt.length === 10 ? encryptPan(rawToEncrypt) : null;
    const masked = maskPan(rawToEncrypt || profile.pan);

    const secureProfile: FamilyPanProfile = {
      ...profile,
      pan: masked,
    };
    const panHash = rawToEncrypt && isRawPan(rawToEncrypt) ? hashPanForLookup(rawToEncrypt) : undefined;

    const database = executor ?? repoDb();
    if (database) {
      try {
        await database.insert(schema.familyPansTable).values({
          id: secureProfile.id,
          userId,
          name: secureProfile.name,
          relationship: secureProfile.relationship,
          pan: secureProfile.pan,
          panEncrypted: encrypted,
          panHash: panHash || null,
          broker: secureProfile.broker,
          dematId: secureProfile.dematId,
          bankUpi: secureProfile.bankUpi,
          createdAt: new Date(secureProfile.createdAt || Date.now()),
        });
      } catch (err) {
        // Surface the failure: reporting success here made the PAN vanish on the next read.
        handleDbError('inserting family_pan', err);
        throw err;
      }
      return secureProfile;
    }

    const memoryStore = getUserPansStore();
    const ownedProfile = { ...secureProfile, userId, panHash, panEncrypted: encrypted ?? undefined };
    const existingIdx = memoryStore.findIndex((p) => p.id === secureProfile.id);
    if (existingIdx === -1) {
      memoryStore.push(ownedProfile);
    } else if (memoryStore[existingIdx].userId === userId) {
      memoryStore[existingIdx] = ownedProfile;
    }

    return secureProfile;
  }

  /** Deletes one of the user's PAN profiles; false when no such profile exists. */
  static async deletePan(id: string, userId: string): Promise<boolean> {
    const database = repoDb();
    if (database) {
      try {
        const removed = await database
          .delete(schema.familyPansTable)
          .where(and(eq(schema.familyPansTable.id, id), eq(schema.familyPansTable.userId, userId)))
          .returning({ id: schema.familyPansTable.id });
        if (removed.length > 0) {
          await database
            .delete(schema.panAllotmentScansTable)
            .where(and(eq(schema.panAllotmentScansTable.panId, id), eq(schema.panAllotmentScansTable.userId, userId)));
        }
        return removed.length > 0;
      } catch (err) {
        handleDbError('deleting family_pan', err);
        throw err;
      }
    }

    const memoryStore = getUserPansStore();
    const idx = memoryStore.findIndex((p) => p.id === id && p.userId === userId);
    if (idx !== -1) {
      memoryStore.splice(idx, 1);
      return true;
    }
    return false;
  }

  // ==========================================
  // 2. IPO Applications
  // ==========================================

  static async getApplications(symbol: string | undefined, userId: string): Promise<IpoApplication[]> {
    const database = userDataDb();
    if (database) {
      try {
        const query = database
          .select()
          .from(schema.ipoApplicationsTable)
          .where(
            symbol
              ? and(
                  eq(schema.ipoApplicationsTable.userId, userId),
                  eq(schema.ipoApplicationsTable.ipoSymbol, symbol.toUpperCase())
                )
              : eq(schema.ipoApplicationsTable.userId, userId)
          )
          .orderBy(desc(schema.ipoApplicationsTable.appliedAt));

        const rows = await query;
        return rows.map((r) => ({
          id: r.id,
          ipoSymbol: r.ipoSymbol,
          companyName: r.companyName,
          panId: r.panId,
          panNumber: r.panNumber,
          holderName: r.holderName,
          relationship: r.relationship as IpoApplication['relationship'],
          category: r.category as IpoApplication['category'],
          lots: r.lots,
          shares: r.shares,
          bidPrice: Number(r.bidPrice),
          blockedAmount: Number(r.blockedAmount),
          status: r.status as IpoApplication['status'],
          allottedShares: r.allottedShares || 0,
          appliedAt: r.appliedAt ? r.appliedAt.toISOString() : new Date().toISOString(),
        }));
      } catch (err) {
        handleDbError('querying ipo_applications', err);
        throw err;
      }
    }

    let list = getApplicationsStore().filter((a) => a.userId === userId);
    if (symbol) {
      list = list.filter((a) => a.ipoSymbol.toUpperCase() === symbol.toUpperCase());
    }
    return list;
  }

  static async saveApplication(app: IpoApplication, userId: string): Promise<IpoApplication> {
    const database = userDataDb();
    if (database) {
      try {
        await database.insert(schema.ipoApplicationsTable).values({
          id: app.id,
          userId,
          ipoSymbol: app.ipoSymbol.toUpperCase(),
          companyName: app.companyName,
          panId: app.panId,
          panNumber: app.panNumber,
          holderName: app.holderName,
          relationship: app.relationship,
          category: app.category,
          lots: app.lots,
          shares: app.shares,
          bidPrice: app.bidPrice.toString(),
          blockedAmount: app.blockedAmount.toString(),
          status: app.status,
          allottedShares: app.allottedShares || 0,
          appliedAt: new Date(app.appliedAt || Date.now()),
        });
      } catch (err) {
        handleDbError('inserting ipo_application', err);
        throw err;
      }
      return app;
    }

    const memoryStore = getApplicationsStore();
    const ownedApp = { ...app, userId };
    const existingIdx = memoryStore.findIndex((a) => a.id === app.id);
    if (existingIdx === -1) {
      memoryStore.unshift(ownedApp);
    } else if (memoryStore[existingIdx].userId === userId) {
      memoryStore[existingIdx] = ownedApp;
    }

    return app;
  }

  static async updateApplicationStatus(
    id: string,
    userId: string,
    status: IpoApplication['status'],
    allottedShares?: number
  ): Promise<boolean> {
    const database = userDataDb();
    if (database) {
      try {
        const rows = await database
          .update(schema.ipoApplicationsTable)
          .set({
            status,
            allottedShares: allottedShares !== undefined ? allottedShares : 0,
          })
          .where(and(eq(schema.ipoApplicationsTable.id, id), eq(schema.ipoApplicationsTable.userId, userId)))
          .returning({ id: schema.ipoApplicationsTable.id });
        return rows.length > 0;
      } catch (err) {
        handleDbError('updating ipo_application status', err);
        throw err;
      }
    }

    // Memory store (owner-scoped)
    return updateMemoryAppStatus(id, status, allottedShares, userId);
  }

  /** Deletes one of the user's application records and its allotment P&L entry. False when it is not theirs. */
  static async deleteApplication(id: string, userId: string): Promise<boolean> {
    const database = userDataDb();
    if (database) {
      try {
        return await database.transaction(async (tx) => {
          const removed = await tx
            .delete(schema.ipoApplicationsTable)
            .where(and(eq(schema.ipoApplicationsTable.id, id), eq(schema.ipoApplicationsTable.userId, userId)))
            .returning({ id: schema.ipoApplicationsTable.id });
          if (removed.length === 0) return false;
          await tx
            .delete(schema.portfolioPnlJournalTable)
            .where(and(eq(schema.portfolioPnlJournalTable.applicationId, id), eq(schema.portfolioPnlJournalTable.userId, userId)));
          return true;
        });
      } catch (err) {
        handleDbError('deleting ipo_application', err);
        throw err;
      }
    }
    const memoryStore = getApplicationsStore();
    const idx = memoryStore.findIndex((a) => a.id === id && a.userId === userId);
    if (idx === -1) return false;
    memoryStore.splice(idx, 1);
    return true;
  }

  // ==========================================
  // 3. Demat Portfolio Holdings (PostgreSQL Persistence & User Isolation)
  // ==========================================

  static async getHoldings(userId: string): Promise<HoldingItem[]> {
    const database = repoDb();
    if (database) {
      try {
        const rows = await database
          .select()
          .from(schema.portfolioHoldingsTable)
          .where(eq(schema.portfolioHoldingsTable.userId, userId))
          .orderBy(desc(schema.portfolioHoldingsTable.updatedAt));
        return rows.map(rowToHolding);
      } catch (err) {
        handleDbError('querying portfolio_holdings', err);
        throw err;
      }
    }

    return inMemoryHoldings.get(userId) || [];
  }

  static async countHoldings(userId: string): Promise<number> {
    const database = repoDb();
    if (database) {
      const [row] = await database
        .select({ n: count() })
        .from(schema.portfolioHoldingsTable)
        .where(eq(schema.portfolioHoldingsTable.userId, userId));
      return Number(row?.n ?? 0);
    }
    return (inMemoryHoldings.get(userId) || []).length;
  }

  /**
   * Stores imported holdings, one row per security per user.
   *
   * - merge (default): each imported security replaces the user's existing row for the same
   *   ISIN or symbol, including rows from older imports, so re-uploading a statement updates
   *   holdings instead of duplicating them. Other securities are kept.
   * - replace: the statement is a full snapshot, so every earlier imported row is removed.
   *
   * Rows created by the IPO allotment P&L sync are left alone in both modes. Runs in one
   * transaction with batched inserts; throws if the database write fails.
   */
  static async saveHoldings(
    holdings: HoldingItem[],
    userId: string,
    options: { replace?: boolean } = {}
  ): Promise<void> {
    const securityKey = (h: Pick<HoldingItem, 'isin' | 'symbol'>) => h.isin || `SYM:${h.symbol.toUpperCase()}`;
    const database = repoDb();
    if (database) {
      const T = schema.portfolioHoldingsTable;
      const now = new Date();
      const rows = holdings.map((h) => ({
        id: holdingStorageId(userId, securityKey(h)),
        userId,
        symbol: h.symbol.toUpperCase().slice(0, 32),
        isin: h.isin,
        companyName: h.companyName.slice(0, 256),
        quantity: h.quantity.toFixed(4),
        averageBuyPrice: h.averageBuyPrice.toFixed(2),
        currentPrice: h.currentPrice.toFixed(2),
        isIpoAllotment: h.isIpoAllotment,
        importedFromBroker: (h.importedFromBroker || 'generic').slice(0, 64),
        updatedAt: now,
      }));
      const notIpoSync = or(isNull(T.importedFromBroker), ne(T.importedFromBroker, IPO_SYNC_SOURCE));

      try {
        await database.transaction(async (tx) => {
          if (options.replace) {
            await tx.delete(T).where(and(eq(T.userId, userId), notIpoSync));
          } else if (rows.length > 0) {
            const isins = [...new Set(rows.map((r) => r.isin).filter(Boolean))];
            const symbols = [...new Set(rows.map((r) => r.symbol))];
            const sameSecurity = isins.length ? or(inArray(T.isin, isins), inArray(T.symbol, symbols)) : inArray(T.symbol, symbols);
            await tx.delete(T).where(and(eq(T.userId, userId), notIpoSync, sameSecurity));
          }
          for (let i = 0; i < rows.length; i += INSERT_BATCH_SIZE) {
            await tx
              .insert(T)
              .values(rows.slice(i, i + INSERT_BATCH_SIZE))
              .onConflictDoUpdate({
                target: T.id,
                set: {
                  quantity: sql`excluded.quantity`,
                  averageBuyPrice: sql`excluded.average_buy_price`,
                  currentPrice: sql`excluded.current_price`,
                  isIpoAllotment: sql`excluded.is_ipo_allotment`,
                  importedFromBroker: sql`excluded.imported_from_broker`,
                  updatedAt: sql`excluded.updated_at`,
                },
              });
          }
        });
      } catch (err) {
        handleDbError('saving holdings to DB', err);
        throw err;
      }
      return;
    }

    const existing = options.replace ? [] : inMemoryHoldings.get(userId) || [];
    const incoming = new Set(holdings.flatMap((h) => [securityKey(h), `SYM:${h.symbol.toUpperCase()}`]));
    const kept = existing.filter((e) => !incoming.has(securityKey(e)) && !incoming.has(`SYM:${e.symbol.toUpperCase()}`));
    const stored = holdings.map((h) => ({ ...h, id: holdingStorageId(userId, securityKey(h)) }));
    inMemoryHoldings.set(userId, [...stored, ...kept]);
  }

  static async deleteHolding(id: string, userId: string): Promise<boolean> {
    const database = repoDb();
    if (database) {
      try {
        const removed = await database
          .delete(schema.portfolioHoldingsTable)
          .where(and(eq(schema.portfolioHoldingsTable.id, id), eq(schema.portfolioHoldingsTable.userId, userId)))
          .returning({ id: schema.portfolioHoldingsTable.id });
        return removed.length > 0;
      } catch (err) {
        handleDbError('deleting holding from DB', err);
        throw err;
      }
    }

    const list = inMemoryHoldings.get(userId) || [];
    const idx = list.findIndex((h) => h.id === id);
    if (idx !== -1) {
      list.splice(idx, 1);
      inMemoryHoldings.set(userId, list);
      return true;
    }
    return false;
  }

  static async clearHoldings(userId: string): Promise<boolean> {
    const database = repoDb();
    if (database) {
      try {
        await database
          .delete(schema.portfolioHoldingsTable)
          .where(eq(schema.portfolioHoldingsTable.userId, userId));
      } catch (err) {
        handleDbError('clearing holdings from DB', err);
        throw err;
      }
    }

    inMemoryHoldings.set(userId, []);
    return true;
  }

  // ==========================================
  // 4. Exchange Telemetry & Subscription Snapshots
  // ==========================================

  static async saveExchangeSnapshot(
    symbol: string,
    snapshotType: 'SUBSCRIPTION' | 'CANDLES' | 'REGISTRAR',
    data: unknown
  ): Promise<boolean> {
    if (this.isDatabaseActive() && db) {
      try {
        await db.insert(schema.exchangeSnapshotsTable).values({
          symbol: symbol.toUpperCase(),
          snapshotType,
          data,
          createdAt: new Date(),
        });
        return true;
      } catch (err) {
        handleDbError('caching exchange snapshot', err);
      }
    }
    return false;
  }

  static async getLatestSnapshot(
    symbol: string,
    snapshotType: 'SUBSCRIPTION' | 'CANDLES' | 'REGISTRAR'
  ): Promise<unknown | null> {
    if (this.isDatabaseActive() && db) {
      try {
        const rows = await db
          .select()
          .from(schema.exchangeSnapshotsTable)
          .where(
            and(
              eq(schema.exchangeSnapshotsTable.symbol, symbol.toUpperCase()),
              eq(schema.exchangeSnapshotsTable.snapshotType, snapshotType)
            )
          )
          .orderBy(desc(schema.exchangeSnapshotsTable.createdAt))
          .limit(1);

        if (rows.length > 0) {
          return rows[0].data;
        }
      } catch (err) {
        handleDbError('reading exchange snapshot', err);
      }
    }
    return null;
  }

  // ==========================================
  // 4. Persistence of Subscription, Quotes, and OHLC to Postgres
  // ==========================================

  static async saveSubscriptionTelemetry(
    symbol: string,
    retail: number,
    nii: number,
    qib: number,
    total: number,
    employee: number = 0,
    ipoId?: string
  ): Promise<boolean> {
    if (this.isDatabaseActive() && db) {
      try {
        await db.insert(schema.ipoSubscriptionsTable).values({
          ipoId: ipoId || symbol.toLowerCase(),
          symbol: symbol.toUpperCase(),
          retail: retail.toFixed(2),
          nii: nii.toFixed(2),
          qib: qib.toFixed(2),
          employee: employee.toFixed(2),
          total: total.toFixed(2),
          recordedAt: new Date(),
        });
        return true;
      } catch (err) {
        handleDbError('persisting subscription telemetry', err);
      }
    }
    return false;
  }

  static async saveGmpHistory(
    symbol: string,
    gmp: number,
    gmpPercent?: number,
    source: string = 'Consensus Feed',
    ipoId?: string
  ): Promise<boolean> {
    if (this.isDatabaseActive() && db) {
      try {
        await db.insert(schema.ipoGmpHistoryTable).values({
          ipoId: ipoId || symbol.toLowerCase(),
          symbol: symbol.toUpperCase(),
          gmp: gmp.toFixed(2),
          gmpPercent: gmpPercent !== undefined ? gmpPercent.toFixed(2) : null,
          source,
          recordedAt: new Date(),
        });
        return true;
      } catch (err) {
        handleDbError('persisting GMP history', err);
      }
    }
    return false;
  }

  static async saveMarketQuote(quote: {
    symbol: string;
    ltp: number;
    open: number;
    high: number;
    low: number;
    previousClose: number;
    volume?: number;
    change?: number;
    changePercent?: number;
  }): Promise<boolean> {
    if (this.isDatabaseActive() && db) {
      try {
        await db
          .insert(schema.marketQuotesTable)
          .values({
            symbol: quote.symbol.toUpperCase(),
            ltp: quote.ltp.toFixed(2),
            open: quote.open.toFixed(2),
            high: quote.high.toFixed(2),
            low: quote.low.toFixed(2),
            previousClose: quote.previousClose.toFixed(2),
            volume: quote.volume || 0,
            change: (quote.change || quote.ltp - quote.previousClose).toFixed(2),
            changePercent: (
              quote.changePercent ||
              ((quote.ltp - quote.previousClose) / (quote.previousClose || 1)) * 100
            ).toFixed(2),
            timestamp: new Date(),
          })
          .onConflictDoUpdate({
            target: schema.marketQuotesTable.symbol,
            set: {
              ltp: quote.ltp.toFixed(2),
              open: quote.open.toFixed(2),
              high: quote.high.toFixed(2),
              low: quote.low.toFixed(2),
              previousClose: quote.previousClose.toFixed(2),
              volume: quote.volume || 0,
              change: (quote.change || quote.ltp - quote.previousClose).toFixed(2),
              changePercent: (
                quote.changePercent ||
                ((quote.ltp - quote.previousClose) / (quote.previousClose || 1)) * 100
              ).toFixed(2),
              timestamp: new Date(),
            },
          });
        return true;
      } catch (err) {
        handleDbError('saving market quote', err);
      }
    }
    return false;
  }

  static async saveOhlcCandles(
    symbol: string,
    timeframe: string,
    candles: Array<{
      timestamp: Date;
      open: number;
      high: number;
      low: number;
      close: number;
      volume?: number;
    }>
  ): Promise<boolean> {
    if (this.isDatabaseActive() && db && candles.length > 0) {
      try {
        const values = candles.map((c) => ({
          symbol: symbol.toUpperCase(),
          timeframe,
          timestamp: c.timestamp,
          open: c.open.toFixed(2),
          high: c.high.toFixed(2),
          low: c.low.toFixed(2),
          close: c.close.toFixed(2),
          volume: c.volume || 0,
        }));
        await db.insert(schema.marketOhlcTable).values(values);
        return true;
      } catch (err) {
        handleDbError('persisting OHLC candles', err);
      }
    }
    return false;
  }

  // ==========================================
  // 5. User Watchlist with User Isolation
  // ==========================================

  static async getWatchlist(userId: string): Promise<string[]> {
    const database = userDataDb();
    if (database) {
      try {
        const rows = await database
          .select()
          .from(schema.marketWatchlistTable)
          .where(eq(schema.marketWatchlistTable.userId, userId))
          .orderBy(desc(schema.marketWatchlistTable.addedAt));

        return rows.map((r) => r.symbol);
      } catch (err) {
        handleDbError('querying watchlist', err);
        throw err;
      }
    }

    const memoryList = inMemoryWatchlist.get(userId) || [];
    return memoryList.map((m) => m.symbol);
  }

  static async toggleWatchlist(
    userId: string,
    symbol: string,
    companyName?: string,
    action?: 'add' | 'remove'
  ): Promise<{ watchlisted: boolean; symbol: string }> {
    const sym = symbol.toUpperCase().trim();

    const database = userDataDb();
    if (database) {
      try {
        const existing = await database
          .select()
          .from(schema.marketWatchlistTable)
          .where(
            and(
              eq(schema.marketWatchlistTable.userId, userId),
              eq(schema.marketWatchlistTable.symbol, sym)
            )
          )
          .limit(1);

        // An explicit action is idempotent: adding a saved symbol or removing an absent one changes nothing.
        const saved = existing.length > 0;
        if (action && saved === (action === 'add')) return { watchlisted: saved, symbol: sym };
        if (saved) {
          await database
            .delete(schema.marketWatchlistTable)
            .where(
              and(
                eq(schema.marketWatchlistTable.userId, userId),
                eq(schema.marketWatchlistTable.symbol, sym)
              )
            );
          return { watchlisted: false, symbol: sym };
        } else {
          await database.insert(schema.marketWatchlistTable).values({
            id: `watch_${crypto.randomUUID()}`,
            userId,
            symbol: sym,
            companyName: companyName || sym,
            addedAt: new Date(),
          });
          return { watchlisted: true, symbol: sym };
        }
      } catch (err) {
        handleDbError('toggling watchlist in DB', err);
        throw err;
      }
    }

    // Memory store fallback
    const list = inMemoryWatchlist.get(userId) || [];
    const idx = list.findIndex((m) => m.symbol === sym);
    if (action && (idx !== -1) === (action === 'add')) return { watchlisted: idx !== -1, symbol: sym };
    if (idx !== -1) {
      list.splice(idx, 1);
      inMemoryWatchlist.set(userId, list);
      return { watchlisted: false, symbol: sym };
    } else {
      list.push({
        id: `watch_${crypto.randomUUID()}`,
        symbol: sym,
        companyName: companyName || sym,
        addedAt: new Date().toISOString(),
      });
      inMemoryWatchlist.set(userId, list);
      return { watchlisted: true, symbol: sym };
    }
  }

  // ==========================================
  // 6. Notification Center
  // ==========================================

  static async getNotifications(userId: string) {
    if (this.isDatabaseActive() && db) {
      try {
        return await db
          .select()
          .from(schema.notificationsTable)
          .where(eq(schema.notificationsTable.userId, userId))
          .orderBy(desc(schema.notificationsTable.createdAt))
          .limit(50);
      } catch (err) {
        handleDbError('reading notifications', err);
      }
    }

    // No invented sample alerts: an empty list when nothing has been recorded.
    return inMemoryNotifications.get(userId) || [];
  }

  static async createNotification(
    userId: string,
    type: string,
    title: string,
    message: string,
    symbol?: string,
    metadata?: Record<string, unknown> | null
  ) {
    const notif: NotificationRow = {
      id: `notif_${crypto.randomUUID()}`,
      userId,
      type,
      title,
      message,
      symbol: symbol ? symbol.toUpperCase() : null,
      read: false,
      metadata: metadata || null,
      createdAt: new Date(),
    };

    if (this.isDatabaseActive() && db) {
      try {
        await db.insert(schema.notificationsTable).values(notif);
      } catch (err) {
        handleDbError('inserting notification to DB', err);
      }
    }

    const list = inMemoryNotifications.get(userId) || [];
    list.unshift(notif);
    inMemoryNotifications.set(userId, list);
    return notif;
  }

  static async markNotificationRead(id: string, userId: string) {
    if (this.isDatabaseActive() && db) {
      try {
        await db
          .update(schema.notificationsTable)
          .set({ read: true })
          .where(and(eq(schema.notificationsTable.id, id), eq(schema.notificationsTable.userId, userId)));
      } catch (err) {
        handleDbError('marking notification read', err);
      }
    }

    const list = inMemoryNotifications.get(userId) || [];
    const item = list.find((n) => n.id === id);
    if (item) item.read = true;
    return true;
  }

  static async markAllNotificationsRead(userId: string) {
    if (this.isDatabaseActive() && db) {
      try {
        await db
          .update(schema.notificationsTable)
          .set({ read: true })
          .where(and(eq(schema.notificationsTable.userId, userId), eq(schema.notificationsTable.read, false)));
      } catch (err) {
        handleDbError('marking notifications read', err);
      }
    }

    for (const n of inMemoryNotifications.get(userId) || []) n.read = true;
    return true;
  }

  /** Deletes one of the user's notifications (scoped to the owner). */
  static async deleteNotification(id: string, userId: string) {
    if (this.isDatabaseActive() && db) {
      try {
        await db
          .delete(schema.notificationsTable)
          .where(and(eq(schema.notificationsTable.id, id), eq(schema.notificationsTable.userId, userId)));
      } catch (err) {
        handleDbError('deleting notification', err);
      }
    }
    const list = inMemoryNotifications.get(userId);
    if (list) inMemoryNotifications.set(userId, list.filter((n) => n.id !== id));
    return true;
  }

  /** Deletes all of the user's notifications. Alert de-duplication lives in notification_log, so nothing is re-sent. */
  static async deleteAllNotifications(userId: string) {
    if (this.isDatabaseActive() && db) {
      try {
        await db.delete(schema.notificationsTable).where(eq(schema.notificationsTable.userId, userId));
      } catch (err) {
        handleDbError('deleting notifications', err);
      }
    }
    inMemoryNotifications.delete(userId);
    return true;
  }

  // ==========================================
  // 7. DPDP Compliance: Right to be Forgotten (Data Purge)
  // ==========================================

  static async purgeUserData(userId: string): Promise<boolean> {
    if (!userId) return false;

    const database = userDataDb();
    if (database) {
      try {
        // All or nothing: a partial erasure must not be reported as complete.
        await database.transaction(async (tx) => {
          // notification_log has no user id; it is keyed by the user's application ids.
          const applications = await tx
            .select({ id: schema.ipoApplicationsTable.id })
            .from(schema.ipoApplicationsTable)
            .where(eq(schema.ipoApplicationsTable.userId, userId));
          if (applications.length > 0) {
            await tx.delete(schema.notificationLogTable).where(inArray(schema.notificationLogTable.applicationId, applications.map((a) => a.id)));
          }
          for (const table of [
            schema.familyPansTable,
            schema.panAllotmentScansTable,
            schema.ipoApplicationsTable,
            schema.portfolioPnlJournalTable,
            schema.portfolioHoldingsTable,
            schema.marketWatchlistTable,
            schema.allotmentNotesTable,
            schema.allotmentFollowsTable,
            schema.pushSubscriptionsTable,
            schema.notificationsTable,
            schema.sessionsTable,
          ]) {
            await tx.delete(table).where(eq(table.userId, userId));
          }
          // The account itself stays, without the PAN given at sign-up.
          await tx.update(schema.usersTable).set({ primaryPan: null, primaryPanHash: null }).where(eq(schema.usersTable.id, userId));
        });
      } catch (err) {
        handleDbError('purging user data from DB', err);
        throw err;
      }
    }

    inMemoryWatchlist.delete(userId);
    inMemoryNotifications.delete(userId);
    inMemoryHoldings.delete(userId);

    // In-memory PAN and application stores are shared arrays keyed by userId per record.
    const pans = getUserPansStore();
    for (let i = pans.length - 1; i >= 0; i--) {
      if (pans[i].userId === userId) pans.splice(i, 1);
    }
    const apps = getApplicationsStore();
    for (let i = apps.length - 1; i >= 0; i--) {
      if (apps[i].userId === userId) apps.splice(i, 1);
    }
    return true;
  }
}
