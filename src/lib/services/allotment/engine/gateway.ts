import { createHash } from 'crypto';
import { and, eq, sql } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { getRedisClient } from '@/lib/redis';
import { decryptPan } from '@/lib/security/panEncryption';
import { effectiveRegistrarSlug, fallbackAllotmentUrl, getRegistrar } from '@/lib/registrars';
import { IpoRepository, todayIst } from '@/lib/repositories/ipo.repository';
import { PnLCalculationService } from '@/lib/services/pnl.service';
import { LinkIntimeAdapter } from './linkintime.adapter';
import { KFintechAdapter } from './kfintech.adapter';
import { BigshareAdapter } from './bigshare.adapter';
import { MaashitlaAdapter } from './maashitla.adapter';
import { SkylineAdapter } from './skyline.adapter';
import { BREAKER_THRESHOLD, BREAKER_WINDOW_SECONDS, CACHE_TTL_SECONDS, LOCK_TTL_MS, isAutomatedRegistrar } from './config';
import { breakerKey, cacheKey, hashPan, isValidPan, lockKey, maskPan, normalizePan, manualOutcome } from './helpers';
import { recordRegistrarHealth } from './health';
import {
  AllotmentNotFoundError,
  FINAL_STATUSES,
  type AdapterOutcome,
  type AllotmentResult,
  type RegistrarAdapter,
} from './types';

/**
 * Dual-path allotment engine (ported from the overhaul branch).
 *  Path A: registrar adapter behind timeout, cache, per-PAN lock and circuit breaker.
 *  Path B: deterministic deep link (MANUAL_VERIFICATION_REQUIRED) whenever Path A is not possible.
 * Only final outcomes (ALLOTTED / NOT_ALLOTTED) are cached or persisted, so retries can still succeed.
 * Raw PANs are decrypted only inside this service and never logged, cached or returned.
 */

export interface VerifyResult extends AllotmentResult {
  applicationId?: string;
  /** True when this call moved the application from PENDING to a final status. */
  transitioned: boolean;
  refundAmount?: number;
}

type RedisLike = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: Array<string | number>): Promise<'OK' | null>;
  del(...keys: string[]): Promise<number>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
};

export interface GatewayDeps {
  adapters?: Partial<Record<string, RegistrarAdapter>>;
  redis?: RedisLike;
  directQuery?: boolean;
  /** Overrides REGISTRAR_LINK_WATCH (tests). */
  linkWatch?: boolean;
  now?: () => Date;
}

const defaultAdapters = (): Record<string, RegistrarAdapter> => ({
  linkintime: new LinkIntimeAdapter(),
  kfintech: new KFintechAdapter(),
  bigshare: new BigshareAdapter(),
  maashitla: new MaashitlaAdapter(),
  skyline: new SkylineAdapter(),
});

/** Registrars with authorized B2B credentials may be queried even when the public-endpoint flag is off. */
function hasAuthorizedCredentials(slug: string): boolean {
  const map: Record<string, string | undefined> = {
    linkintime: process.env.MUFG_INTIME_API_KEY || process.env.LINKINTIME_API_KEY,
    kfintech: process.env.KFINTECH_API_KEY,
    bigshare: process.env.BIGSHARE_API_KEY,
  };
  return Boolean(map[slug]);
}

/** Direct registrar queries are opt-in: undocumented public endpoints, CAPTCHA and terms-of-use risk. */
export function isDirectQueryEnabled(): boolean {
  return process.env.REGISTRAR_DIRECT_QUERY === 'true';
}

/** Watching registrar company lists for the allotment link opening is on unless explicitly turned off. */
export function isLinkWatchEnabled(): boolean {
  return process.env.REGISTRAR_LINK_WATCH !== 'false';
}

interface IpoForCheck {
  symbol: string;
  companyName: string;
  id: string;
  registrarSlug: string;
  registrarCompanyId: string | null;
  allotmentDate: string | null;
}

export class AllotmentGatewayService {
  private readonly adapters: Record<string, RegistrarAdapter>;
  private readonly redis: RedisLike;
  /** Whether direct registrar queries are switched on (REGISTRAR_DIRECT_QUERY). */
  readonly directQuery: boolean;
  private readonly linkWatch: boolean;
  private readonly now: () => Date;

  constructor(deps: GatewayDeps = {}) {
    this.adapters = { ...defaultAdapters(), ...(deps.adapters as Record<string, RegistrarAdapter>) };
    this.redis = deps.redis ?? (getRedisClient() as unknown as RedisLike);
    this.directQuery = deps.directQuery ?? isDirectQueryEnabled();
    this.linkWatch = deps.linkWatch ?? isLinkWatchEnabled();
    this.now = deps.now ?? (() => new Date());
  }

  /** True when an automatic lookup could be attempted for this registrar. */
  canQuery(slug: string): boolean {
    return Boolean(this.adapters[slug]) && isAutomatedRegistrar(slug) && (this.directQuery || hasAuthorizedCredentials(slug));
  }

  /**
   * True when the registrar's public company list can be watched to see when an IPO's allotment link
   * opens. This reads only the list of issuers (no PAN), so it is on unless REGISTRAR_LINK_WATCH=false.
   */
  canWatchList(slug: string): boolean {
    return Boolean(this.adapters[slug]?.resolveCompanyId) && isAutomatedRegistrar(slug) && this.linkWatch;
  }

  /**
   * Checks whether the registrar's company list shows this IPO, which is when its allotment link opens.
   * Returns the registrar company id when listed, null when not listed or the registrar could not be read.
   */
  async findOnRegistrarList(slug: string, companyName: string): Promise<string | null> {
    const adapter = this.adapters[slug];
    if (!adapter?.resolveCompanyId || !this.canWatchList(slug)) return null;
    return adapter.resolveCompanyId(companyName).catch(() => null);
  }

  /** Resolves and stores the registrar's company id for an IPO (used by the daily prep job). */
  async resolveCompanyId(ipo: { id: string; companyName: string; registrarSlug: string }): Promise<string | null> {
    const adapter = this.adapters[ipo.registrarSlug];
    if (!adapter?.resolveCompanyId || !this.canQuery(ipo.registrarSlug)) return null;
    const companyId = await adapter.resolveCompanyId(ipo.companyName).catch(() => null);
    if (companyId) {
      await getDb().update(schema.iposTable).set({ registrarCompanyId: companyId }).where(eq(schema.iposTable.id, ipo.id));
    }
    return companyId;
  }

  // ------------------------------------------------------------------ circuit breaker
  private async breakerOpen(slug: string): Promise<boolean> {
    const v = await this.redis.get(breakerKey(slug)).catch(() => null);
    return Number(v || 0) >= BREAKER_THRESHOLD;
  }
  private async recordFailure(slug: string) {
    try {
      const n = await this.redis.incr(breakerKey(slug));
      if (n === 1) await this.redis.expire(breakerKey(slug), BREAKER_WINDOW_SECONDS);
    } catch {
      /* breaker is best-effort */
    }
  }
  private async recordSuccess(slug: string) {
    await this.redis.del(breakerKey(slug)).catch(() => 0);
  }

  /** Core Path A/B decision for one (IPO, PAN). Shared by persisted and ad-hoc checks. */
  private async checkRegistrar(ipo: IpoForCheck, rawPan: string): Promise<{ outcome: AdapterOutcome; source: AllotmentResult['source'] }> {
    const slug = ipo.registrarSlug;

    if (ipo.allotmentDate && todayIst(this.now()) < ipo.allotmentDate) {
      return {
        outcome: {
          status: 'PENDING',
          errorCode: 'NOT_PUBLISHED',
          message: `Allotment is expected on ${ipo.allotmentDate}; results are not published yet.`,
        },
        source: 'fallback',
      };
    }

    const adapter = this.adapters[slug];
    if (!adapter || !isAutomatedRegistrar(slug)) {
      return {
        outcome: manualOutcome('UNSUPPORTED_REGISTRAR', `Automatic checks are not available for ${getRegistrar(slug).name}. Verify on the registrar site.`),
        source: 'fallback',
      };
    }
    if (!this.directQuery && !hasAuthorizedCredentials(slug)) {
      await recordRegistrarHealth(slug, 'skipped', 0, 'DIRECT_QUERY_DISABLED', this.now(), this.redis);
      return {
        outcome: manualOutcome('DIRECT_QUERY_DISABLED', 'Automatic registrar lookups are turned off. Verify in one click on the registrar site.'),
        source: 'fallback',
      };
    }
    if (await this.breakerOpen(slug)) {
      await recordRegistrarHealth(slug, 'skipped', 0, 'CIRCUIT_OPEN', this.now(), this.redis);
      return {
        outcome: manualOutcome('CIRCUIT_OPEN', `${getRegistrar(slug).name} is not responding reliably right now. Verify on the registrar site.`),
        source: 'fallback',
      };
    }

    let companyId = ipo.registrarCompanyId;
    if (!companyId && adapter.resolveCompanyId) {
      companyId = await adapter.resolveCompanyId(ipo.companyName).catch(() => null);
      if (companyId) {
        await getDb().update(schema.iposTable).set({ registrarCompanyId: companyId }).where(eq(schema.iposTable.id, ipo.id));
      }
    }
    if (!companyId) {
      return {
        outcome: manualOutcome('COMPANY_NOT_FOUND', `${ipo.companyName} is not listed on the registrar's allotment page yet.`),
        source: 'fallback',
      };
    }

    const started = Date.now();
    const outcome = await adapter.checkStatus(companyId, rawPan);
    const latency = Date.now() - started;
    if (outcome.status === 'MANUAL_VERIFICATION_REQUIRED') {
      await this.recordFailure(slug);
      await recordRegistrarHealth(slug, 'failure', latency, outcome.errorCode, this.now(), this.redis);
    } else {
      await this.recordSuccess(slug);
      await recordRegistrarHealth(slug, 'success', latency, undefined, this.now(), this.redis);
    }
    return { outcome, source: 'registrar' };
  }

  private build(
    symbol: string,
    rawPan: string,
    registrarSlug: string,
    sharesApplied: number,
    outcome: AdapterOutcome,
    source: AllotmentResult['source']
  ): AllotmentResult {
    return {
      symbol,
      panNumber: maskPan(rawPan),
      status: outcome.status,
      sharesApplied: outcome.sharesApplied ?? sharesApplied,
      sharesAllotted: outcome.status === 'ALLOTTED' ? outcome.sharesAllotted ?? 0 : 0,
      applicationNumber: outcome.applicationNumber,
      dpId: outcome.dpId,
      message: outcome.message,
      fallbackUrl: fallbackAllotmentUrl(registrarSlug),
      registrar: getRegistrar(registrarSlug).name,
      registrarSlug,
      source,
      errorCode: outcome.errorCode,
      checkedAt: this.now().toISOString(),
    };
  }

  /** Checks one of the user's recorded applications and persists a final outcome exactly once. */
  async verifyApplication(applicationId: string, opts: { userId?: string } = {}): Promise<VerifyResult> {
    const db = getDb();

    // 1. Hydrate: application + IPO + PAN (the raw PAN is decrypted only here, server-side).
    const rows = await db
      .select({ app: schema.ipoApplicationsTable, ipo: schema.iposTable, pan: schema.familyPansTable })
      .from(schema.ipoApplicationsTable)
      .leftJoin(schema.iposTable, eq(schema.iposTable.symbol, schema.ipoApplicationsTable.ipoSymbol))
      .leftJoin(
        schema.familyPansTable,
        and(eq(schema.familyPansTable.id, schema.ipoApplicationsTable.panId), eq(schema.familyPansTable.userId, schema.ipoApplicationsTable.userId))
      )
      .where(
        opts.userId
          ? and(eq(schema.ipoApplicationsTable.id, applicationId), eq(schema.ipoApplicationsTable.userId, opts.userId))
          : eq(schema.ipoApplicationsTable.id, applicationId)
      )
      .limit(1);
    const row = rows[0];
    if (!row) throw new AllotmentNotFoundError('Application not found.');
    const { app, ipo, pan } = row;
    const symbol = app.ipoSymbol;
    const lotSize = ipo?.lotSize ?? null;
    const sharesApplied = lotSize ? app.lots * lotSize : app.shares;
    const rawPan = pan?.panEncrypted ? normalizePan(decryptPan(pan.panEncrypted)) : '';
    const slug = effectiveRegistrarSlug(ipo?.registrarSlug, ipo?.registrar);

    const bookkeeping = async (errorCode: string | null) => {
      await db
        .update(schema.ipoApplicationsTable)
        .set({ checkedAt: this.now(), attemptCount: sql`${schema.ipoApplicationsTable.attemptCount} + 1`, lastErrorCode: errorCode })
        .where(eq(schema.ipoApplicationsTable.id, applicationId));
    };

    // Already final in the database: nothing to fetch.
    if (FINAL_STATUSES.has(app.allotmentStatus as never)) {
      return {
        ...this.build(
          symbol,
          rawPan || 'XXXXX0000X',
          slug,
          sharesApplied,
          { status: app.allotmentStatus as 'ALLOTTED' | 'NOT_ALLOTTED', sharesAllotted: app.allottedShares ?? 0, message: 'Result already recorded.' },
          'database'
        ),
        panNumber: app.panNumber,
        applicationId,
        transitioned: false,
      };
    }

    if (!ipo) {
      await bookkeeping('UNSUPPORTED_REGISTRAR');
      return {
        ...this.build(symbol, rawPan || 'XXXXX0000X', slug, sharesApplied, manualOutcome('UNSUPPORTED_REGISTRAR', `${symbol} is not in the IPO directory yet.`), 'fallback'),
        panNumber: app.panNumber,
        applicationId,
        transitioned: false,
      };
    }
    if (!isValidPan(rawPan)) {
      await bookkeeping('INVALID_PAN');
      return {
        ...this.build(symbol, 'XXXXX0000X', slug, sharesApplied, manualOutcome('INVALID_PAN', 'The PAN for this application could not be read. Re-save the PAN profile.'), 'fallback'),
        panNumber: app.panNumber,
        applicationId,
        transitioned: false,
      };
    }

    const panHash = hashPan(rawPan);

    // 2. Cache lookup (final outcomes only).
    const cached = await this.redis.get(cacheKey(symbol, panHash)).catch(() => null);
    let outcome: AdapterOutcome | null = null;
    let source: AllotmentResult['source'] = 'cache';
    if (cached) outcome = JSON.parse(cached) as AdapterOutcome;

    let lockAcquired = false;
    try {
      if (!outcome) {
        // 3. Lock per (symbol, PAN) so concurrent checks do not hit the registrar twice.
        lockAcquired = (await this.redis.set(lockKey(symbol, panHash), '1', 'PX', LOCK_TTL_MS, 'NX').catch(() => 'OK')) === 'OK';
        if (!lockAcquired) {
          return {
            ...this.build(symbol, rawPan, slug, sharesApplied, { status: 'PENDING', errorCode: 'LOCKED', message: 'A check for this PAN is already in progress.' }, 'fallback'),
            applicationId,
            transitioned: false,
          };
        }
        // 4. Breaker + routing + adapter.
        const r = await this.checkRegistrar(
          { symbol, companyName: ipo.companyName, id: ipo.id, registrarSlug: slug, registrarCompanyId: ipo.registrarCompanyId, allotmentDate: ipo.allotmentDate },
          rawPan
        );
        outcome = r.outcome;
        source = r.source;
        if (isCacheable(outcome)) {
          await this.redis.set(cacheKey(symbol, panHash), JSON.stringify(outcome), 'EX', CACHE_TTL_SECONDS).catch(() => null);
        }
      }

      // A recorded bid is never closed by a "no record" answer: the registrar may not have published it
      // yet, and some registrars answer a failed request the same way. It stays pending (the user can note it).
      if (outcome.errorCode === 'NO_APPLICATION') {
        outcome = { status: 'PENDING', errorCode: 'NO_APPLICATION', message: 'The registrar has no record of this application yet.' };
      }
      const result = this.build(symbol, rawPan, slug, sharesApplied, outcome, source);
      let transitioned = false;
      let refundAmount: number | undefined;

      // 5. Persist idempotently: only PENDING rows change, so a final result is written once.
      if (FINAL_STATUSES.has(outcome.status)) {
        const updated = await db
          .update(schema.ipoApplicationsTable)
          .set({
            allotmentStatus: outcome.status,
            allottedShares: result.sharesAllotted,
            status: outcome.status === 'ALLOTTED' ? 'Allotted' : 'Not Allotted',
          })
          .where(and(eq(schema.ipoApplicationsTable.id, applicationId), eq(schema.ipoApplicationsTable.allotmentStatus, 'PENDING')))
          .returning({ id: schema.ipoApplicationsTable.id });
        transitioned = updated.length > 0;

        // 6. P&L sync on a fresh transition (the journal also records refunds for NOT_ALLOTTED).
        if (transitioned) {
          await PnLCalculationService.syncUserPnL(app.userId);
          const issuePrice = ipo.issuePrice ? Number(ipo.issuePrice) : ipo.priceHigh ? Number(ipo.priceHigh) : Number(app.bidPrice);
          refundAmount = Math.max(0, Number(app.blockedAmount) - result.sharesAllotted * issuePrice);
        }
      }

      // 7. Bookkeeping, always.
      await bookkeeping(outcome.errorCode ?? null);
      return { ...result, applicationId, transitioned, refundAmount };
    } finally {
      if (lockAcquired) await this.redis.del(lockKey(symbol, panHash)).catch(() => 0);
    }
  }

  /**
   * Ad-hoc check of a PAN for an IPO (not persisted). Callers must first confirm the PAN belongs
   * to the signed-in user or their saved family (audit M1); see /api/allotment/check.
   */
  async checkPan(symbol: string, pan: string): Promise<AllotmentResult> {
    const rawPan = normalizePan(pan);
    const ipo = await IpoRepository.getBySymbol(symbol);
    if (!ipo) throw new AllotmentNotFoundError(`IPO ${symbol} is not in the IPO directory.`);
    const slug = effectiveRegistrarSlug(ipo.registrarSlug, ipo.registrar);
    const panHash = hashPan(rawPan);
    const cached = await this.redis.get(cacheKey(ipo.symbol, panHash)).catch(() => null);
    if (cached) return this.build(ipo.symbol, rawPan, slug, 0, JSON.parse(cached), 'cache');

    const lock = (await this.redis.set(lockKey(ipo.symbol, panHash), '1', 'PX', LOCK_TTL_MS, 'NX').catch(() => 'OK')) === 'OK';
    if (!lock) {
      return this.build(ipo.symbol, rawPan, slug, 0, { status: 'PENDING', errorCode: 'LOCKED', message: 'A check for this PAN is already in progress.' }, 'fallback');
    }
    try {
      const row = await getDb()
        .select({ cid: schema.iposTable.registrarCompanyId })
        .from(schema.iposTable)
        .where(eq(schema.iposTable.id, ipo.id))
        .limit(1);
      const { outcome, source } = await this.checkRegistrar(
        { symbol: ipo.symbol, companyName: ipo.companyName, id: ipo.id, registrarSlug: slug, registrarCompanyId: row[0]?.cid ?? null, allotmentDate: ipo.allotmentDate },
        rawPan
      );
      if (isCacheable(outcome)) {
        await this.redis.set(cacheKey(ipo.symbol, panHash), JSON.stringify(outcome), 'EX', CACHE_TTL_SECONDS).catch(() => null);
      }
      return this.build(ipo.symbol, rawPan, slug, 0, outcome, source);
    } finally {
      await this.redis.del(lockKey(ipo.symbol, panHash)).catch(() => 0);
    }
  }

  /**
   * Checks one of the user's saved PANs for an IPO, whether or not a bid was recorded for it.
   *  - A recorded application for this PAN and IPO goes through verifyApplication (persistence, P&L, refund).
   *  - Otherwise the registrar is asked directly (checkPan); a final answer that is not NO_APPLICATION means
   *    the PAN did apply, so the application is recorded with the registrar's figures, exactly once.
   * The PAN is looked up scoped to userId, so another user's PAN id is rejected.
   */
  async checkSavedPan(userId: string, panId: string, symbol: string): Promise<SavedPanResult> {
    const db = getDb();
    const sym = symbol.toUpperCase();
    const panRows = await db
      .select()
      .from(schema.familyPansTable)
      .where(and(eq(schema.familyPansTable.id, panId), eq(schema.familyPansTable.userId, userId)))
      .limit(1);
    const pan = panRows[0];
    if (!pan) throw new AllotmentNotFoundError('PAN profile not found.');

    const existing = await db
      .select({ id: schema.ipoApplicationsTable.id })
      .from(schema.ipoApplicationsTable)
      .where(
        and(
          eq(schema.ipoApplicationsTable.userId, userId),
          eq(schema.ipoApplicationsTable.panId, panId),
          eq(schema.ipoApplicationsTable.ipoSymbol, sym)
        )
      )
      .limit(1);
    if (existing[0]) {
      const r = await this.verifyApplication(existing[0].id, { userId });
      return { ...r, outcome: r.status, created: false };
    }

    const rawPan = pan.panEncrypted ? normalizePan(decryptPan(pan.panEncrypted)) : '';
    if (!isValidPan(rawPan)) {
      const ipo = await IpoRepository.getBySymbol(sym);
      const slug = effectiveRegistrarSlug(ipo?.registrarSlug, ipo?.registrar);
      return {
        ...this.build(sym, 'XXXXX0000X', slug, 0, manualOutcome('INVALID_PAN', 'This PAN could not be read. Re-save the PAN profile.'), 'fallback'),
        panNumber: pan.pan,
        outcome: 'MANUAL_VERIFICATION_REQUIRED',
        transitioned: false,
        created: false,
      };
    }

    const result = await this.checkPan(sym, rawPan);
    if (!FINAL_STATUSES.has(result.status)) return { ...result, outcome: result.status, transitioned: false, created: false };
    if (result.errorCode === 'NO_APPLICATION') return { ...result, outcome: 'NO_APPLICATION', transitioned: false, created: false };

    // The PAN applied: record the application from the registrar's figures (idempotent by id).
    const ipo = await IpoRepository.getBySymbol(sym);
    const issuePrice = ipo?.issuePrice ?? ipo?.priceHigh ?? 0;
    const lotSize = ipo?.lotSize && ipo.lotSize > 0 ? ipo.lotSize : 0;
    const shares = result.sharesApplied > 0 ? result.sharesApplied : result.sharesAllotted;
    const lots = lotSize ? Math.max(1, Math.round(shares / lotSize)) : 1;
    const blocked = Math.round(shares * issuePrice * 100) / 100;
    const applicationId = autoApplicationId(userId, panId, sym);
    const inserted = await db
      .insert(schema.ipoApplicationsTable)
      .values({
        id: applicationId,
        userId,
        ipoSymbol: sym,
        companyName: ipo?.companyName ?? sym,
        panId,
        panNumber: pan.pan,
        holderName: pan.name,
        relationship: pan.relationship,
        category: 'Retail',
        lots,
        shares,
        bidPrice: String(issuePrice),
        blockedAmount: String(blocked),
        status: result.status === 'ALLOTTED' ? 'Allotted' : 'Not Allotted',
        allottedShares: result.sharesAllotted,
        allotmentStatus: result.status,
        checkedAt: this.now(),
        attemptCount: 1,
      })
      .onConflictDoNothing()
      .returning({ id: schema.ipoApplicationsTable.id });
    const created = inserted.length > 0;
    let refundAmount: number | undefined;
    if (created) {
      await PnLCalculationService.syncUserPnL(userId);
      refundAmount = Math.max(0, blocked - result.sharesAllotted * issuePrice);
    }
    return { ...result, panNumber: pan.pan, applicationId, outcome: result.status, transitioned: created, created, refundAmount };
  }
}

/** Only real registrar records are cached; a "no record" answer is always asked again. */
function isCacheable(outcome: AdapterOutcome): boolean {
  return FINAL_STATUSES.has(outcome.status) && outcome.errorCode !== 'NO_APPLICATION';
}

/** Outcome of a saved-PAN check: the four statuses, plus NO_APPLICATION when the PAN did not apply. */
export type SavedPanOutcome = AllotmentResult['status'] | 'NO_APPLICATION';

export interface SavedPanResult extends VerifyResult {
  outcome: SavedPanOutcome;
  /** True when this call recorded a new application found at the registrar. */
  created: boolean;
}

/** Stable id for an application recorded from a saved-PAN scan, so concurrent scans insert it once. */
export function autoApplicationId(userId: string, panId: string, symbol: string): string {
  return `auto_${createHash('sha256').update(`${userId}:${panId}:${symbol.toUpperCase()}`).digest('hex').slice(0, 40)}`;
}
