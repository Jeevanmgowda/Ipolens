import { and, asc, eq, gte, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { todayIst } from '@/lib/repositories/ipo.repository';
import { createHash } from 'crypto';
import { effectiveRegistrarSlug, fallbackAllotmentUrl, getRegistrar } from '@/lib/registrars';
import { notifyAllotmentOutcome } from '@/lib/services/notification.service';
import { PnLCalculationService } from '@/lib/services/pnl.service';
import { AllotmentGatewayService } from './gateway';
import { MAX_ATTEMPTS } from './config';

/**
 * Scheduled allotment work, run from Vercel Cron routes (see vercel.json):
 *  - runAllotmentCycle (every 30 min): registrar link watch, allotment-day alerts, then verification of due applications.
 *  - runDailyAllotmentPrep (daily): registrar company-id pre-resolution and listing-day P&L refresh.
 */

const DAY_MS = 24 * 3600 * 1000;
const shift = (day: string, days: number) => new Date(new Date(`${day}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);

/** Up to `limit` PENDING applications whose allotment date has arrived, least recently checked first. */
export async function selectDueApplications(limit = 50, now = new Date()) {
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
        lte(schema.iposTable.allotmentDate, todayIst(now)),
        lt(schema.ipoApplicationsTable.attemptCount, MAX_ATTEMPTS)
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

export interface CycleResult {
  announced: number;
  checked: number;
  finals: number;
  manual: number;
}

export async function runAllotmentCycle(
  opts: { limit?: number; now?: Date; gateway?: AllotmentGatewayService } = {}
): Promise<CycleResult> {
  const now = opts.now ?? new Date();
  const gateway = opts.gateway ?? new AllotmentGatewayService({ now: () => now });
  await watchAllotmentLinks(now, gateway).catch(() => 0);
  const announced = await announceAllotmentOut(now);
  const due = await selectDueApplications(opts.limit ?? 50, now);
  let finals = 0;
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
  return { announced, checked: due.length, finals, manual };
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
