import { and, asc, eq, gte, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { todayIst } from '@/lib/repositories/ipo.repository';
import { effectiveRegistrarSlug } from '@/lib/registrars';
import { notifyAllotmentOutcome } from '@/lib/services/notification.service';
import { PnLCalculationService } from '@/lib/services/pnl.service';
import { AllotmentGatewayService } from './gateway';
import { MAX_ATTEMPTS } from './config';

/**
 * Scheduled allotment work, run from Vercel Cron routes (see vercel.json):
 *  - runAllotmentCycle (every 30 min): "allotment out" notices, then verification of due applications.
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

/**
 * "Allotment out" detection: PENDING applications whose IPO's allotment date is today (or within the
 * last two days, in case a run was missed) get one ALLOTMENT_OUT notice per channel (deduplicated by
 * notification_log), before the result itself is known.
 */
export async function announceAllotmentOut(now = new Date(), limit = 200): Promise<number> {
  const today = todayIst(now);
  const rows = await getDb()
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
        lte(schema.iposTable.allotmentDate, today),
        gte(schema.iposTable.allotmentDate, shift(today, -2))
      )
    )
    .limit(limit);

  let sent = 0;
  for (const r of rows) {
    const result = await notifyAllotmentOutcome({
      applicationId: r.id,
      userId: r.userId,
      outcome: 'ALLOTMENT_OUT',
      symbol: r.symbol,
      companyName: r.companyName,
      holderName: r.holderName,
      panMasked: r.panNumber,
      sharesAllotted: 0,
      refundAmount: 0,
    }).catch(() => null);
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
