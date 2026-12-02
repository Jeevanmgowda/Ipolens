import { and, eq, gte, isNotNull, lte, sql } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import {
  buildAnchorRecord,
  istToday,
  sortAnchorRecords,
  type AnchorLockInRecord,
  type AnchorSourceRow,
} from '@/services/anchorLockInService';

/**
 * Anchor lock-in schedule from the IPO store: every IPO whose 90-day anchor lock-in ends within
 * the window (recently released ones stay visible for `pastDays`), joined with the latest stored
 * exchange quote. Cached briefly in memory; quotes and dates are refreshed by the live sync.
 */

const CACHE_MS = 60_000;
let cache: { key: string; at: number; data: AnchorLockInRecord[] } | null = null;

export function clearAnchorLockInCache(): void {
  cache = null;
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

export async function getAnchorLockInSchedule(opts: { symbol?: string; pastDays?: number; aheadDays?: number; now?: Date } = {}): Promise<{
  today: string;
  data: AnchorLockInRecord[];
}> {
  const today = istToday(opts.now);
  const pastDays = opts.pastDays ?? 15;
  const aheadDays = opts.aheadDays ?? 100;
  const key = `${today}|${pastDays}|${aheadDays}`;
  if (!opts.now && cache && cache.key === key && Date.now() - cache.at < CACHE_MS) {
    return { today, data: filterSymbol(cache.data, opts.symbol) };
  }

  const shift = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const lock30 = sql<string | null>`${schema.iposTable.raw}->>'anchorLockin30'`;
  const lock90 = sql<string | null>`${schema.iposTable.raw}->>'anchorLockin90'`;

  const rows = await getDb()
    .select({
      symbol: schema.iposTable.symbol,
      companyName: schema.iposTable.companyName,
      series: schema.iposTable.series,
      status: schema.iposTable.status,
      listingDate: schema.iposTable.listingDate,
      issuePrice: schema.iposTable.issuePrice,
      priceHigh: schema.iposTable.priceHigh,
      issueSizeCr: schema.iposTable.issueSizeCr,
      anchorLockin30: lock30,
      anchorLockin90: lock90,
      anchorShares: sql<string | null>`${schema.iposTable.raw}->>'anchorShares'`,
      ltp: schema.marketQuotesTable.ltp,
      quoteAt: schema.marketQuotesTable.timestamp,
    })
    .from(schema.iposTable)
    .leftJoin(schema.marketQuotesTable, eq(schema.marketQuotesTable.symbol, schema.iposTable.symbol))
    .where(and(isNotNull(lock30), isNotNull(lock90), gte(lock90, shift(-pastDays)), lte(lock30, shift(aheadDays))))
    .limit(200);

  const records = rows
    .map((r) =>
      buildAnchorRecord(
        {
          symbol: r.symbol,
          companyName: r.companyName,
          series: r.series,
          status: r.status,
          listingDate: r.listingDate,
          issuePrice: num(r.issuePrice) ?? num(r.priceHigh),
          issueSizeCr: num(r.issueSizeCr),
          anchorLockin30: r.anchorLockin30,
          anchorLockin90: r.anchorLockin90,
          anchorShares: num(r.anchorShares),
          ltp: num(r.ltp),
          quoteAt: r.quoteAt ? new Date(r.quoteAt).toISOString() : null,
        } satisfies AnchorSourceRow,
        today
      )
    )
    .filter((r): r is AnchorLockInRecord => r !== null);

  const data = sortAnchorRecords(records);
  if (!opts.now) cache = { key, at: Date.now(), data };
  return { today, data: filterSymbol(data, opts.symbol) };
}

function filterSymbol(data: AnchorLockInRecord[], symbol?: string) {
  return symbol ? data.filter((r) => r.symbol === symbol) : data;
}
