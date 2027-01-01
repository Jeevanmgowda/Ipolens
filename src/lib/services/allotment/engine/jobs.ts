import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { getDb, schema } from '@/db';
import { todayIst } from '@/lib/repositories/ipo.repository';
import { createHash, randomUUID } from 'crypto';
import { effectiveRegistrarSlug, fallbackAllotmentUrl, getRegistrar } from '@/lib/registrars';
import { notifyAllotmentOutcome } from '@/lib/services/notification.service';
import { PnLCalculationService } from '@/lib/services/pnl.service';
import { AllotmentGatewayService } from './gateway';
import { FREQUENT_ATTEMPTS, MAX_ATTEMPTS, RETRY_BACKOFF_MS } from './config';

/**
 * Scheduled allotment work, run from the /api/cron routes (see scheduled-jobs.yml):
 *  - runAllotmentCycle (every 15 to 30 min): registrar link watch, allotment-day alerts, saved-PAN look-ups once the
 *    allotment link is open, then verification of due applications.
 *  - runDailyAllotmentPrep (daily): registrar company-id pre-resolution and listing-day P&L refresh.
 */

const DAY_MS = 24 * 3600 * 1000;
const shift = (day: string, days: number) => new Date(new Date(`${day}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);

/** Attempts left, and not retried too soon: every cycle at first, then at most every RETRY_BACKOFF_MS. */
function retryDue(attemptCount: PgColumn, checkedAt: PgColumn, now: Date) {
  return and(
    lt(attemptCount, MAX_ATTEMPTS),
    or(lt(attemptCount, FREQUENT_ATTEMPTS), isNull(checkedAt), lte(checkedAt, new Date(now.getTime() - RETRY_BACKOFF_MS)))
  );
}

/** Up to `limit` PENDING applications whose allotment results can be out, least recently checked first. */
export async function selectDueApplications(limit = 50, now = new Date()) {
  const today = todayIst(now);
  return getDb()
    .select({
      id: schema.ipoApplicationsTable.id,
      userId: schema.ipoApplicationsTable.userId,
      symbol: schema.ipoApplicationsTable.ipoSymbol,
      companyName: schema.ipoApplicationsTable.companyName,
      holderName: schema.ipoApplicationsTable.holderName,
      panNumber: schema.ipoApplicationsTable.panNumber,
    })
    .from(schema.ipoApplicationsTable)
    .innerJoin(schema.iposTable, eq(schema.iposTable.symbol, schema.ipoApplicationsTable.ipoSymbol))
    .where(
      and(
        eq(schema.ipoApplicationsTable.allotmentStatus, 'PENDING'),
        isNotNull(schema.iposTable.allotmentDate),
        // On the allotment date itself, wait until results can be out (the same rule as scanSavedPans).
        or(
          lt(schema.iposTable.allotmentDate, today),
          and(
            eq(schema.iposTable.allotmentDate, today),
            istHourOf(now) >= LINK_FALLBACK_HOUR_IST ? undefined : isNotNull(schema.iposTable.allotmentLinkLiveAt)
          )
        ),
        retryDue(schema.ipoApplicationsTable.attemptCount, schema.ipoApplicationsTable.checkedAt, now)
      )
    )
    .orderBy(sql`${schema.ipoApplicationsTable.checkedAt} asc nulls first`, asc(schema.ipoApplicationsTable.appliedAt))
    .limit(limit);
}

/** Hour (IST) on the allotment date from which "results due today" alerts go out and registrar lists are watched. */
export const ANNOUNCE_HOUR_IST = 10;

/**
 * Hour (IST) on the allotment date after which a "check now" alert goes out even when the registrar's
 * link was not seen opening (registrar not watchable, or its list could not be read). Registrars
 * usually publish results by the evening of the allotment date.
 */
export const LINK_FALLBACK_HOUR_IST = 18;

const istHourOf = (now: Date) => new Date(now.getTime() + 5.5 * 3600 * 1000).getUTCHours();
const userHash = (userId: string) => createHash('sha256').update(userId).digest('hex').slice(0, 16);

/** Stable notification_log key for one user's IPO-level "results due today" alert (fits varchar(64)). */
export function announcementKey(userId: string, symbol: string): string {
  return `out:${symbol.toUpperCase()}:${userHash(userId)}`;
}

/** Stable notification_log key for one user's IPO-level "allotment link is live" alert. */
export function linkLiveKey(userId: string, symbol: string): string {
  return `live:${symbol.toUpperCase()}:${userHash(userId)}`;
}

/** IPOs whose allotment alerts may go out now: allotment date in the last two days, today only from ANNOUNCE_HOUR_IST. */
function alertWindow(now: Date) {
  const today = todayIst(now);
  const ipos = schema.iposTable;
  const latest = istHourOf(now) >= ANNOUNCE_HOUR_IST ? today : shift(today, -1);
  const earliest = shift(today, -2);
  return and(isNotNull(ipos.allotmentDate), lte(ipos.allotmentDate, latest), gte(ipos.allotmentDate, earliest));
}

/** Everyone to alert for IPOs in the alert window: users with a still-pending application, and followers. */
async function alertTargets(now: Date, limit: number) {
  const ipos = schema.iposTable;
  const apps = schema.ipoApplicationsTable;
  const follows = schema.allotmentFollowsTable;
  const dueWindow = alertWindow(now);
  const cols = {
    userId: apps.userId,
    symbol: ipos.symbol,
    companyName: ipos.companyName,
    registrar: ipos.registrar,
    registrarSlug: ipos.registrarSlug,
    allotmentDate: ipos.allotmentDate,
    linkLiveAt: ipos.allotmentLinkLiveAt,
  };

  const [appRows, followRows] = await Promise.all([
    getDb().select(cols).from(apps).innerJoin(ipos, eq(ipos.symbol, apps.ipoSymbol)).where(and(eq(apps.allotmentStatus, 'PENDING'), dueWindow)).limit(limit),
    getDb()
      .select({ ...cols, userId: follows.userId })
      .from(follows)
      .innerJoin(ipos, eq(ipos.symbol, follows.symbol))
      .where(dueWindow)
      .limit(limit),
  ]);

  const targets = new Map<string, (typeof appRows)[number] & { applications: number }>();
  for (const r of appRows) {
    const k = `${r.userId}|${r.symbol}`;
    const cur = targets.get(k);
    if (cur) cur.applications++;
    else targets.set(k, { ...r, applications: 1 });
  }
  for (const r of followRows) {
    const k = `${r.userId}|${r.symbol}`;
    if (!targets.has(k)) targets.set(k, { ...r, applications: 0 });
  }
  return [...targets.values()];
}

/**
 * Watches the registrar's public company list for IPOs in the alert window that someone is waiting on.
 * When the IPO appears there, its allotment link is open: allotment_link_live_at is set (and the
 * registrar company id stored for later lookups). Only reads issuer lists, never PANs.
 * Returns the number of IPOs newly seen live.
 */
export async function watchAllotmentLinks(now = new Date(), gateway = new AllotmentGatewayService({ now: () => now }), limit = 500): Promise<number> {
  const ipos = schema.iposTable;
  const pending = new Map<string, { companyName: string; registrar: string | null; registrarSlug: string | null }>();
  for (const t of await alertTargets(now, limit)) {
    if (!t.linkLiveAt) pending.set(t.symbol, t);
  }
  // Saved PANs are scanned for every IPO in the window (scanSavedPans), so watch those IPOs too.
  if (await anySavedPan()) {
    const rows = await getDb()
      .select({ symbol: ipos.symbol, companyName: ipos.companyName, registrar: ipos.registrar, registrarSlug: ipos.registrarSlug })
      .from(ipos)
      .where(and(alertWindow(now), isNull(ipos.allotmentLinkLiveAt)))
      .limit(limit);
    for (const r of rows) if (!pending.has(r.symbol)) pending.set(r.symbol, r);
  }

  let seen = 0;
  for (const [symbol, ipo] of pending) {
    const slug = effectiveRegistrarSlug(ipo.registrarSlug, ipo.registrar);
    if (!gateway.canWatchList(slug)) continue;
    const companyId = await gateway.findOnRegistrarList(slug, ipo.companyName);
    if (!companyId) continue;
    await getDb()
      .update(ipos)
      .set({ allotmentLinkLiveAt: now, registrarCompanyId: sql`coalesce(${ipos.registrarCompanyId}, ${companyId})` })
      .where(and(eq(ipos.symbol, symbol), isNull(ipos.allotmentLinkLiveAt)));
    seen++;
  }
  return seen;
}

/**
 * Allotment alerts, once per user and IPO for everyone who recorded a still-pending application or asked
 * to be notified (allotment_follows), each with the registrar's allotment link:
 *  1. "Results due today": on the allotment date from ANNOUNCE_HOUR_IST, unless the link is already open.
 *  2. "Allotment link is live": as soon as the registrar's list shows the IPO (watchAllotmentLinks), or as a
 *     "check now" fallback from LINK_FALLBACK_HOUR_IST on the allotment date when it was not seen opening.
 * Runs until two days after the allotment date; notification_log keeps it to one alert per channel.
 * Returns the number of in-app alerts created.
 */
export async function announceAllotmentOut(now = new Date(), limit = 500): Promise<number> {
  const today = todayIst(now);
  const hour = istHourOf(now);
  let sent = 0;
  for (const t of await alertTargets(now, limit)) {
    const slug = effectiveRegistrarSlug(t.registrarSlug, t.registrar);
    const base = {
      userId: t.userId,
      symbol: t.symbol,
      companyName: t.companyName,
      holderName: '',
      panMasked: '',
      sharesAllotted: 0,
      refundAmount: 0,
      registrarName: getRegistrar(slug).name,
      registrarUrl: fallbackAllotmentUrl(slug),
      applicationCount: t.applications,
    };
    const fallbackDue = (t.allotmentDate ?? '') < today || hour >= LINK_FALLBACK_HOUR_IST;
    let notice: Parameters<typeof notifyAllotmentOutcome>[0] | null = null;
    if (t.linkLiveAt) {
      notice = { ...base, applicationId: linkLiveKey(t.userId, t.symbol), outcome: 'ALLOTMENT_LINK_LIVE', linkLiveAt: t.linkLiveAt };
    } else if (fallbackDue) {
      notice = { ...base, applicationId: linkLiveKey(t.userId, t.symbol), outcome: 'ALLOTMENT_LINK_LIVE' };
    } else if (t.allotmentDate === today) {
      notice = { ...base, applicationId: announcementKey(t.userId, t.symbol), outcome: 'ALLOTMENT_OUT' };
    }
    if (!notice) continue;
    const result = await notifyAllotmentOutcome(notice).catch(() => null);
    if (result && result.IN_APP === 'SENT') sent++;
  }
  return sent;
}

/** True when some user turned on automatic look-ups and has a saved PAN to look up. */
async function anySavedPan(): Promise<boolean> {
  const rows = await getDb()
    .select({ id: schema.familyPansTable.id })
    .from(schema.familyPansTable)
    .innerJoin(schema.usersTable, and(eq(schema.usersTable.id, schema.familyPansTable.userId), eq(schema.usersTable.autoAllotmentCheck, true)))
    .where(isNotNull(schema.familyPansTable.panEncrypted))
    .limit(1);
  return rows.length > 0;
}

/** Saved-PAN look-ups per cycle, across all users, so a cycle stays inside the cron time limit. */
export const DEFAULT_SCAN_BUDGET = 200;

function scanBudget(): number {
  const n = Number(process.env.ALLOTMENT_SCAN_BUDGET);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_SCAN_BUDGET;
}

const SCAN_FINAL = ['ALLOTTED', 'NOT_ALLOTTED', 'NO_APPLICATION'] as const;

/** Runs fn over items with at most `limit` in flight, pausing briefly after each so a registrar is never burst. */
async function mapLimit<T>(items: T[], limit: number, fn: (t: T) => Promise<void>, jitter: boolean): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++];
        await fn(item);
        if (jitter) await new Promise((r) => setTimeout(r, 150 + Math.random() * 250));
      }
    })
  );
}

/**
 * True once the registrar has returned a real allotment record (allotted or not allotted) for this IPO to
 * IPOLENS: an application finalised from a registrar answer, not one noted by the user or a "no record".
 */
async function registrarReturnedRecords(symbol: string): Promise<boolean> {
  const apps = schema.ipoApplicationsTable;
  const rows = await getDb()
    .select({ id: apps.id })
    .from(apps)
    .where(
      and(
        eq(apps.ipoSymbol, symbol),
        inArray(apps.allotmentStatus, ['ALLOTTED', 'NOT_ALLOTTED']),
        or(isNull(apps.lastErrorCode), notInArray(apps.lastErrorCode, ['USER_RECORDED', 'NO_APPLICATION']))
      )
    )
    .limit(1);
  return rows.length > 0;
}

export interface ScanResult {
  /** Saved-PAN look-ups made this cycle. */
  scanned: number;
  /** Results that became final this cycle and were notified (allotted or not allotted). */
  finals: number;
  /** Look-ups where the registrar returned no record for the PAN (NO_APPLICATION, or NO_RECORD while unconfirmed). */
  noApplication: number;
}

interface SavedPanWork {
  userId: string;
  panId: string;
  holderName: string;
  panMasked: string;
  symbol: string;
  companyName: string;
}

/**
 * Looks up each saved PAN at the registrar, stores the answer and alerts on new final results. Shared by the
 * scheduled scan and the "Check all now" button. Adds its counts to `result`.
 */
async function lookUpSavedPans(work: SavedPanWork[], gateway: AllotmentGatewayService, now: Date, jitter: boolean, result: ScanResult): Promise<void> {
  const scans = schema.panAllotmentScansTable;
  // Some registrars answer a failed request exactly like "no record" (an empty result), so "didn't apply" is
  // only trusted once the registrar has returned a real record for the IPO. Until then it is NO_RECORD and
  // asked again next time.
  const confirmed = new Map<string, boolean>();
  const isConfirmed = async (symbol: string) => {
    if (!confirmed.has(symbol)) confirmed.set(symbol, await registrarReturnedRecords(symbol));
    return confirmed.get(symbol)!;
  };

  await mapLimit(
    work,
    2,
    async (w) => {
      result.scanned++;
      const r = await gateway.checkSavedPan(w.userId, w.panId, w.symbol).catch(() => null);
      // Another check of this PAN is running and will store its own answer.
      if (r?.errorCode === 'LOCKED') return;
      if (r && (r.outcome === 'ALLOTTED' || r.outcome === 'NOT_ALLOTTED') && (r.source === 'registrar' || r.source === 'cache')) confirmed.set(w.symbol, true);
      let outcome: string = r?.outcome ?? 'MANUAL_VERIFICATION_REQUIRED';
      if (outcome === 'NO_APPLICATION' && !(await isConfirmed(w.symbol))) outcome = 'NO_RECORD';
      if (outcome === 'NO_APPLICATION' || outcome === 'NO_RECORD') result.noApplication++;

      // A recorded bid keeps its own status and attempt count; only PANs without one need a scan row.
      const hadApplication = Boolean(r?.applicationId) && !r?.created;
      if (!hadApplication) {
        const values = {
          outcome,
          sharesApplied: r?.sharesApplied ?? 0,
          sharesAllotted: r?.sharesAllotted ?? 0,
          applicationId: r?.applicationId ?? null,
          lastErrorCode: r ? (r.errorCode ?? null) : 'HTTP_ERROR',
          checkedAt: now,
        };
        await getDb()
          .insert(scans)
          .values({ id: `scan_${randomUUID()}`, userId: w.userId, panId: w.panId, ipoSymbol: w.symbol, attemptCount: 1, ...values })
          .onConflictDoUpdate({ target: [scans.panId, scans.ipoSymbol], set: { ...values, attemptCount: sql`${scans.attemptCount} + 1` } });
      }

      if (r?.transitioned && (r.status === 'ALLOTTED' || r.status === 'NOT_ALLOTTED')) {
        result.finals++;
        await notifyAllotmentOutcome({
          applicationId: r.applicationId!,
          userId: w.userId,
          outcome: r.status,
          symbol: w.symbol,
          companyName: w.companyName,
          holderName: w.holderName,
          panMasked: w.panMasked,
          sharesAllotted: r.sharesAllotted,
          refundAmount: r.refundAmount ?? 0,
        }).catch(() => undefined);
      }
    },
    jitter
  );
}

/**
 * Looks up the saved PANs of users who turned on automatic look-ups (users.auto_allotment_check) at the
 * registrar for IPOs whose allotment link is open (seen live on the
 * registrar's list, or from LINK_FALLBACK_HOUR_IST on the allotment date), for allotment dates in the last
 * three days, skipping PANs with a bid recorded for the IPO (the due-applications step verifies those).
 * One pan_allotment_scans row per PAN and IPO records the answer, so a PAN is not queried again
 * once final. A PAN that applied gets its application recorded (see AllotmentGatewayService.checkSavedPan)
 * and one alert; "no application" is stored without an alert. Only runs where automatic look-ups are
 * allowed (REGISTRAR_DIRECT_QUERY or authorised credentials).
 */
export async function scanSavedPans(
  now = new Date(),
  gateway = new AllotmentGatewayService({ now: () => now }),
  opts: { budget?: number; jitter?: boolean } = {}
): Promise<ScanResult> {
  const budget = opts.budget ?? scanBudget();
  const result: ScanResult = { scanned: 0, finals: 0, noApplication: 0 };
  if (budget <= 0) return result;

  const today = todayIst(now);
  const fallbackDue = istHourOf(now) >= LINK_FALLBACK_HOUR_IST;
  const ipos = schema.iposTable;
  const ipoRows = await getDb()
    .select({
      symbol: ipos.symbol,
      companyName: ipos.companyName,
      registrar: ipos.registrar,
      registrarSlug: ipos.registrarSlug,
      allotmentDate: ipos.allotmentDate,
      linkLiveAt: ipos.allotmentLinkLiveAt,
    })
    .from(ipos)
    .where(and(isNotNull(ipos.allotmentDate), lte(ipos.allotmentDate, today), gte(ipos.allotmentDate, shift(today, -3))));
  const open = ipoRows.filter((i) => {
    if (!gateway.canQuery(effectiveRegistrarSlug(i.registrarSlug, i.registrar))) return false;
    return Boolean(i.linkLiveAt) || (i.allotmentDate ?? '') < today || fallbackDue;
  });
  if (!open.length) return result;

  const pans = schema.familyPansTable;
  const scans = schema.panAllotmentScansTable;
  const apps = schema.ipoApplicationsTable;
  const users = schema.usersTable;
  const work: SavedPanWork[] = [];
  for (const ipo of open) {
    if (work.length >= budget) break;
    const rows = await getDb()
      .select({ userId: pans.userId, panId: pans.id, holderName: pans.name, panMasked: pans.pan })
      .from(pans)
      .innerJoin(users, and(eq(users.id, pans.userId), eq(users.autoAllotmentCheck, true)))
      .leftJoin(scans, and(eq(scans.panId, pans.id), eq(scans.ipoSymbol, ipo.symbol)))
      .leftJoin(apps, and(eq(apps.panId, pans.id), eq(apps.userId, pans.userId), eq(apps.ipoSymbol, ipo.symbol)))
      .where(
        and(
          isNotNull(pans.panEncrypted),
          // Recorded bids are verified by the due-applications step of the cycle.
          isNull(apps.id),
          or(isNull(scans.id), and(notInArray(scans.outcome, [...SCAN_FINAL]), retryDue(scans.attemptCount, scans.checkedAt, now)))
        )
      )
      .orderBy(sql`${scans.checkedAt} asc nulls first`, asc(pans.createdAt))
      .limit(budget - work.length);
    for (const r of rows) {
      work.push({ userId: r.userId, panId: r.panId, holderName: r.holderName, panMasked: r.panMasked, symbol: ipo.symbol, companyName: ipo.companyName });
    }
  }

  await lookUpSavedPans(work, gateway, now, opts.jitter ?? true, result);
  return result;
}

export interface CycleResult {
  announced: number;
  checked: number;
  finals: number;
  manual: number;
  /** Saved-PAN look-ups made this cycle (scanSavedPans). */
  scanned: number;
  /** False while REGISTRAR_DIRECT_QUERY is off, which explains a cycle that looks nothing up. */
  directQueryEnabled: boolean;
}

/** PANs looked up per "Check all now" press, so one request stays short and the registrar is never burst. */
export const CHECK_ALL_LIMIT = 20;

export interface CheckAllResult {
  /** PANs looked up by this call. */
  checked: number;
  /** Results that became final in this call. */
  finals: number;
  /** PANs still without a final result that did not fit in this call. */
  remaining: number;
}

/**
 * Looks up all of one user's saved PANs for an IPO now, at the user's own request (so it does not need
 * auto_allotment_check, and is not limited to recent IPOs). PANs whose result is already final are skipped.
 * Callers check first that the registrar can be queried and the allotment date has arrived.
 */
export async function checkAllSavedPans(
  userId: string,
  symbol: string,
  opts: { now?: Date; gateway?: AllotmentGatewayService; jitter?: boolean } = {}
): Promise<CheckAllResult> {
  const now = opts.now ?? new Date();
  const gateway = opts.gateway ?? new AllotmentGatewayService({ now: () => now });
  const sym = symbol.toUpperCase();
  const pans = schema.familyPansTable;
  const scans = schema.panAllotmentScansTable;
  const apps = schema.ipoApplicationsTable;
  const ipos = schema.iposTable;
  const db = getDb();

  const [[ipo], panRows, appRows] = await Promise.all([
    db.select({ companyName: ipos.companyName }).from(ipos).where(eq(ipos.symbol, sym)).limit(1),
    db
      .select({ panId: pans.id, holderName: pans.name, panMasked: pans.pan, outcome: scans.outcome, checkedAt: scans.checkedAt })
      .from(pans)
      .leftJoin(scans, and(eq(scans.panId, pans.id), eq(scans.ipoSymbol, sym)))
      .where(and(eq(pans.userId, userId), isNotNull(pans.panEncrypted)))
      .orderBy(asc(pans.createdAt), asc(pans.id)),
    db
      .select({ panId: apps.panId, status: apps.allotmentStatus, checkedAt: apps.checkedAt })
      .from(apps)
      .where(and(eq(apps.userId, userId), eq(apps.ipoSymbol, sym))),
  ]);

  const open = panRows
    .map((p) => {
      const own = appRows.filter((a) => a.panId === p.panId);
      const final = own.length
        ? own.some((a) => a.status === 'ALLOTTED' || a.status === 'NOT_ALLOTTED')
        : (SCAN_FINAL as readonly string[]).includes(p.outcome ?? '');
      return { ...p, final, last: (own.length ? own[0].checkedAt : p.checkedAt)?.getTime() ?? 0 };
    })
    .filter((p) => !p.final)
    .sort((a, b) => a.last - b.last);

  const work: SavedPanWork[] = open
    .slice(0, CHECK_ALL_LIMIT)
    .map((p) => ({ userId, panId: p.panId, holderName: p.holderName, panMasked: p.panMasked, symbol: sym, companyName: ipo?.companyName ?? sym }));
  const result: ScanResult = { scanned: 0, finals: 0, noApplication: 0 };
  await lookUpSavedPans(work, gateway, now, opts.jitter ?? true, result);
  return { checked: result.scanned, finals: result.finals, remaining: open.length - work.length };
}

export async function runAllotmentCycle(
  opts: { limit?: number; now?: Date; gateway?: AllotmentGatewayService; scanBudget?: number; jitter?: boolean } = {}
): Promise<CycleResult> {
  const now = opts.now ?? new Date();
  const gateway = opts.gateway ?? new AllotmentGatewayService({ now: () => now });
  await watchAllotmentLinks(now, gateway).catch(() => 0);
  const announced = await announceAllotmentOut(now);
  const scan = await scanSavedPans(now, gateway, { budget: opts.scanBudget, jitter: opts.jitter }).catch(
    (): ScanResult => ({ scanned: 0, finals: 0, noApplication: 0 })
  );
  const due = await selectDueApplications(opts.limit ?? 50, now);
  let finals = scan.finals;
  let manual = 0;
  for (const app of due) {
    const r = await gateway.verifyApplication(app.id).catch(() => null);
    if (!r) continue;
    if (r.status === 'MANUAL_VERIFICATION_REQUIRED') manual++;
    if (r.transitioned && (r.status === 'ALLOTTED' || r.status === 'NOT_ALLOTTED')) {
      finals++;
      await notifyAllotmentOutcome({
        applicationId: app.id,
        userId: app.userId,
        outcome: r.status,
        symbol: app.symbol,
        companyName: app.companyName,
        holderName: app.holderName,
        panMasked: app.panNumber,
        sharesAllotted: r.sharesAllotted,
        refundAmount: r.refundAmount ?? 0,
      }).catch(() => undefined);
    }
  }
  return { announced, checked: due.length, finals, manual, scanned: scan.scanned, directQueryEnabled: gateway.directQuery };
}

export interface PrepResult {
  companyIdsResolved: number;
  companyIdsAttempted: number;
  listingRefreshes: number;
}

/**
 * Daily prep:
 *  1. Pre-resolves registrar company ids for IPOs whose allotment is within the next 7 days (or the last
 *     3), so the first user check does not pay for the company-list lookup. Only runs where automatic
 *     queries are allowed (REGISTRAR_DIRECT_QUERY or authorized credentials).
 *  2. Listing-day P&L refresh for IPOs that listed today or in the last two days.
 */
export async function runDailyAllotmentPrep(
  opts: { now?: Date; gateway?: AllotmentGatewayService } = {}
): Promise<PrepResult> {
  const now = opts.now ?? new Date();
  const today = todayIst(now);
  const gateway = opts.gateway ?? new AllotmentGatewayService({ now: () => now });
  const db = getDb();

  const upcoming = await db
    .select({
      id: schema.iposTable.id,
      companyName: schema.iposTable.companyName,
      registrarSlug: schema.iposTable.registrarSlug,
      registrar: schema.iposTable.registrar,
    })
    .from(schema.iposTable)
    .where(
      and(
        isNull(schema.iposTable.registrarCompanyId),
        isNotNull(schema.iposTable.allotmentDate),
        gte(schema.iposTable.allotmentDate, shift(today, -3)),
        lte(schema.iposTable.allotmentDate, shift(today, 7))
      )
    )
    .limit(50);

  let attempted = 0;
  let resolved = 0;
  for (const ipo of upcoming) {
    const slug = effectiveRegistrarSlug(ipo.registrarSlug, ipo.registrar);
    if (!gateway.canQuery(slug)) continue;
    attempted++;
    if (await gateway.resolveCompanyId({ id: ipo.id, companyName: ipo.companyName, registrarSlug: slug })) resolved++;
  }

  const listed = await db
    .select({ symbol: schema.iposTable.symbol })
    .from(schema.iposTable)
    .where(
      and(
        isNotNull(schema.iposTable.listingDate),
        gte(schema.iposTable.listingDate, shift(today, -2)),
        lte(schema.iposTable.listingDate, today)
      )
    );
  let listingRefreshes = 0;
  for (const l of listed) {
    const r = await PnLCalculationService.refreshForSymbol(l.symbol).catch(() => ({ users: 0 }));
    listingRefreshes += r.users;
  }

  return { companyIdsResolved: resolved, companyIdsAttempted: attempted, listingRefreshes };
}
