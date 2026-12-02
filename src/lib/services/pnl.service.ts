import { and, eq, notInArray } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { IpoRepository } from '@/lib/repositories/ipo.repository';

/**
 * P&L sync for IPO allotments (ported from the overhaul branch): one journal row per final
 * application outcome, and one aggregated portfolio holding per (user, IPO) for allotted shares.
 */
export class PnLCalculationService {
  static async syncUserPnL(userId: string): Promise<{ journalRows: number; holdings: number }> {
    const db = getDb();
    const apps = await db.select().from(schema.ipoApplicationsTable).where(eq(schema.ipoApplicationsTable.userId, userId));
    const finals = apps.filter((a) => a.allotmentStatus === 'ALLOTTED' || a.allotmentStatus === 'NOT_ALLOTTED');

    const bySymbol = new Map<string, { shares: number; invested: number; companyName: string }>();
    for (const a of finals) {
      const ipo = await IpoRepository.getBySymbol(a.ipoSymbol);
      const issuePrice = ipo?.issuePrice ?? ipo?.priceHigh ?? Number(a.bidPrice);
      const allotted = a.allotmentStatus === 'ALLOTTED' ? a.allottedShares ?? 0 : 0;
      const invested = allotted * issuePrice;
      const refund = Math.max(0, Number(a.blockedAmount) - invested);
      const listingPrice = ipo?.listingPrice ?? null;
      const values = {
        userId,
        applicationId: a.id,
        symbol: a.ipoSymbol,
        sharesApplied: a.shares,
        sharesAllotted: allotted,
        issuePrice: issuePrice.toFixed(2),
        investedAmount: invested.toFixed(2),
        refundAmount: refund.toFixed(2),
        listingPrice: listingPrice !== null ? listingPrice.toFixed(2) : null,
        listingGainAmount: listingPrice !== null ? ((listingPrice - issuePrice) * allotted).toFixed(2) : null,
        updatedAt: new Date(),
      };
      await db
        .insert(schema.portfolioPnlJournalTable)
        .values(values)
        .onConflictDoUpdate({ target: schema.portfolioPnlJournalTable.applicationId, set: values });

      if (allotted > 0) {
        const cur = bySymbol.get(a.ipoSymbol) || { shares: 0, invested: 0, companyName: a.companyName };
        cur.shares += allotted;
        cur.invested += invested;
        bySymbol.set(a.ipoSymbol, cur);
      }
    }

    for (const [symbol, agg] of bySymbol) {
      const ipo = await IpoRepository.getBySymbol(symbol);
      const avg = agg.invested / agg.shares;
      const current = ipo?.listingPrice ?? avg;
      const id = `ipo_${userId}_${symbol}`.slice(0, 64);
      const values = {
        id,
        userId,
        symbol,
        isin: ipo?.isin || '-',
        companyName: agg.companyName,
        quantity: String(agg.shares),
        averageBuyPrice: avg.toFixed(2),
        currentPrice: current.toFixed(2),
        isIpoAllotment: true,
        importedFromBroker: 'IPO allotment',
        updatedAt: new Date(),
      };
      await db
        .insert(schema.portfolioHoldingsTable)
        .values(values)
        .onConflictDoUpdate({
          target: schema.portfolioHoldingsTable.id,
          set: { quantity: values.quantity, averageBuyPrice: values.averageBuyPrice, currentPrice: values.currentPrice, updatedAt: values.updatedAt },
        });
    }
    // A result that was corrected back (e.g. noted as allotted by mistake) must not leave stale rows.
    const journal = schema.portfolioPnlJournalTable;
    const finalIds = finals.map((a) => a.id);
    await db
      .delete(journal)
      .where(finalIds.length ? and(eq(journal.userId, userId), notInArray(journal.applicationId, finalIds)) : eq(journal.userId, userId));
    const holdings = schema.portfolioHoldingsTable;
    const kept = [...bySymbol.keys()];
    const ipoHoldings = and(eq(holdings.userId, userId), eq(holdings.isIpoAllotment, true), eq(holdings.importedFromBroker, 'IPO allotment'));
    await db.delete(holdings).where(kept.length ? and(ipoHoldings, notInArray(holdings.symbol, kept)) : ipoHoldings);
    return { journalRows: finals.length, holdings: bySymbol.size };
  }

  /**
   * Listing-day refresh: re-syncs every user with a final application for an IPO, so journal
   * listing gains and holding prices pick up the listing price once it is known.
   */
  static async refreshForSymbol(symbol: string): Promise<{ users: number }> {
    const rows = await getDb()
      .selectDistinct({ userId: schema.ipoApplicationsTable.userId })
      .from(schema.ipoApplicationsTable)
      .where(eq(schema.ipoApplicationsTable.ipoSymbol, symbol.toUpperCase()));
    for (const r of rows) await this.syncUserPnL(r.userId);
    return { users: rows.length };
  }

  static async journalFor(userId: string, applicationId: string) {
    const rows = await getDb()
      .select()
      .from(schema.portfolioPnlJournalTable)
      .where(and(eq(schema.portfolioPnlJournalTable.userId, userId), eq(schema.portfolioPnlJournalTable.applicationId, applicationId)))
      .limit(1);
    return rows[0] ?? null;
  }
}
