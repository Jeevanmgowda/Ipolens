import { withoutStaleDayChange } from '@/lib/utils/quoteFreshness';
import { inArray } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { IpoRepository, type IpoDbView } from '@/lib/repositories/ipo.repository';
import type { LiveMarketIpoItem } from '@/types/liveMarket';
import type { IPODataProvider } from './ipoDataProvider';
import { predictGmpForIpo } from './mlListingGainModel';
import { latestRatings } from '@/lib/services/drhp/pipeline';
import { getCanonicalSymbol, KNOWN_SYMBOL_ALIASES } from '@/lib/utils/ipoDeduplication';

/**
 * Reads every IPO from Supabase (written by the sync in src/lib/ingestion) and maps it to the
 * shapes the existing UI expects. Values that are not known stay unknown: numeric fields the
 * UI types as `number` are 0 with a `has…Data` flag set to false, and the UI shows "—".
 *
 * The AI listing-gain estimate is only used when there is no market GMP for an Upcoming/Open
 * issue, and is always flagged `isAiPredictedGmp` so it is never presented as market GMP.
 */

const CACHE_TTL_MS = 15_000;
/** Past this age a cached list is not served at all (rebuilt before answering). */
const CACHE_MAX_STALE_MS = 5 * 60_000;

// Shared by every route bundle in the process (Next dev compiles each route separately, so a
// module-level variable would give each route its own cold cache).
const shared = globalThis as unknown as {
  __ipolensIpoCache?: { at: number; items: LiveMarketIpoItem[] } | null;
  __ipolensIpoBuild?: Promise<LiveMarketIpoItem[]> | null;
};

/**
 * Marks the shared list out of date after new data was written. The old list keeps being served
 * (stale-while-revalidate) while one rebuild runs; pass `{ hard: true }` to drop it entirely.
 */
export function clearSupabaseIpoCache(opts: { hard?: boolean } = {}): void {
  const cached = shared.__ipolensIpoCache;
  if (!cached || opts.hard) {
    shared.__ipolensIpoCache = null;
    return;
  }
  shared.__ipolensIpoCache = { at: Math.min(cached.at, Date.now() - CACHE_TTL_MS), items: cached.items };
}

/** Updates quote fields on already-cached listed IPOs in memory without forcing a full DB rebuild. */
export function patchCachedQuotes(
  quotes: Record<
    string,
    { ltp: number; previousClose: number; change: number; changePercent: number; volume: number; timestamp: string }
  >
): void {
  const cached = shared.__ipolensIpoCache;
  if (!cached) return;
  for (let i = 0; i < cached.items.length; i++) {
    const item = cached.items[i];
    const q = quotes[item.symbol];
    if (!q) continue;
    if (item.quoteUpdatedAt) {
      const existingMs = Date.parse(item.quoteUpdatedAt);
      const incomingMs = Date.parse(q.timestamp);
      if (Number.isFinite(existingMs) && (!Number.isFinite(incomingMs) || incomingMs <= existingMs)) {
        continue;
      }
    }
    cached.items[i] = {
      ...item,
      currentPrice: q.ltp,
      previousClose: q.previousClose,
      dayChange: q.change,
      dayChangePercent: q.changePercent,
      volume: q.volume,
      quoteUpdatedAt: q.timestamp,
    };
  }
}

const dateOr = (d: string | null | undefined, fallback = 'TBD') => d || fallback;

function istToday(now = new Date()): string {
  return new Date(now.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000);
}

export function remainingTimeFor(v: Pick<IpoDbView, 'status' | 'openDate' | 'closeDate'>, now = new Date()): {
  remainingTime: string;
  isClosingSoon: boolean;
} {
  const today = istToday(now);
  if (v.status === 'Listed') return { remainingTime: 'Listed', isClosingSoon: false };
  if (v.status === 'Closed') return { remainingTime: 'Bidding Closed', isClosingSoon: false };
  if (v.status === 'Open' && v.closeDate) {
    const d = daysBetween(today, v.closeDate);
    if (d <= 0) return { remainingTime: 'Closes today', isClosingSoon: true };
    return { remainingTime: `Closes in ${d} day${d === 1 ? '' : 's'}`, isClosingSoon: d <= 1 };
  }
  if (v.status === 'Upcoming' && v.openDate) {
    const d = daysBetween(today, v.openDate);
    if (d > 0) return { remainingTime: `Opens in ${d} day${d === 1 ? '' : 's'}`, isClosingSoon: false };
  }
  return { remainingTime: v.status === 'Upcoming' ? 'Dates to be announced' : 'Open', isClosingSoon: false };
}

interface Quote {
  ltp: number;
  previousClose: number;
  change: number;
  changePercent: number;
  volume: number;
  timestamp: string;
}

async function loadQuotes(symbols: string[]): Promise<Map<string, Quote>> {
  if (!symbols.length) return new Map();
  const rows = await getDb()
    .select()
    .from(schema.marketQuotesTable)
    .where(inArray(schema.marketQuotesTable.symbol, symbols));
  return new Map(
    rows.map((r) => [
      r.symbol,
      withoutStaleDayChange(
        {
          ltp: Number(r.ltp),
          previousClose: Number(r.previousClose),
          change: Number(r.change),
          changePercent: Number(r.changePercent),
          volume: r.volume,
          timestamp: r.timestamp.toISOString(),
        },
        r.timestamp.getTime()
      ),
    ])
  );
}

export function viewToLiveItem(v: IpoDbView, quote?: Quote, now = new Date()): LiveMarketIpoItem {
  const { remainingTime, isClosingSoon } = remainingTimeFor(v, now);
  const hasGmpData = v.gmp !== null;
  const hasSubscriptionData = v.currentSubscription !== null;

  let gmp = v.gmp ?? 0;
  let gmpPercent = v.gmpPercent ?? (v.gmp !== null && v.priceHigh ? Math.round((v.gmp / v.priceHigh) * 10000) / 100 : 0);
  let isAiPredictedGmp = false;
  let predictedListingPrice: number | undefined;

  if (!hasGmpData && (v.status === 'Upcoming' || v.status === 'Open') && v.priceHigh) {
    const ai = predictGmpForIpo({
      symbol: v.symbol,
      companyName: v.companyName,
      price: v.priceHigh,
      series: v.series,
      issueSizeCr: v.issueSizeCr ?? undefined,
      currentSubscription: v.currentSubscription ?? undefined,
      qibSubscription: v.qibSubscription ?? undefined,
      retailSubscription: v.retailSubscription ?? undefined,
      niiSubscription: v.niiSubscription ?? undefined,
      status: v.status,
    });
    if (ai.isAiPredicted) {
      gmp = ai.predictedGmp;
      gmpPercent = ai.predictedGainPct;
      isAiPredictedGmp = true;
      predictedListingPrice = ai.predictedListingPrice;
    }
  } else if (hasGmpData && v.priceHigh) {
    predictedListingPrice = v.priceHigh + gmp;
  }

  const isListed = v.status === 'Listed';
  return {
    id: v.id,
    symbol: v.symbol,
    companyName: v.companyName,
    status: v.status,
    series: v.series,
    priceBand: v.priceBand,
    priceRange: v.priceBand,
    priceLow: v.priceLow ?? 0,
    priceHigh: v.priceHigh ?? 0,
    lotSize: v.lotSize ?? 0,
    minInvestment: v.minInvestment ?? undefined,
    issueSize: v.issueSize,
    issueSizeCr: v.issueSizeCr ?? undefined,
    openDate: dateOr(v.openDate),
    closeDate: dateOr(v.closeDate),
    allotmentDate: dateOr(v.allotmentDate),
    listingDate: dateOr(v.listingDate),
    expectedListingDate: v.listingDate ?? undefined,
    registrar: v.registrar || '—',
    registrarUrl: v.registrarUrl,
    lastUpdated: v.lastUpdated ?? undefined,

    gmp,
    gmpPercent,
    isAiPredictedGmp,
    predictedListingPrice,

    currentSubscription: v.currentSubscription ?? 0,
    retailSubscription: v.retailSubscription ?? 0,
    niiSubscription: v.niiSubscription ?? 0,
    qibSubscription: v.qibSubscription ?? 0,
    employeeSubscription: v.employeeSubscription ?? undefined,
    remainingTime,
    isClosingSoon,

    isListed,
    issuePrice: v.issuePrice ?? undefined,
    listingPrice: v.listingPrice ?? undefined,
    currentPrice: isListed && quote ? quote.ltp : undefined,
    previousClose: isListed && quote ? quote.previousClose : undefined,
    dayChange: isListed && quote ? quote.change : undefined,
    dayChangePercent: isListed && quote ? quote.changePercent : undefined,
    volume: isListed && quote ? quote.volume : undefined,

    hasGmpData,
    hasSubscriptionData,
    gmpSource: v.gmpSource ?? undefined,
    gmpUpdatedAt: v.gmpUpdatedAt ?? undefined,
    subscriptionUpdatedAt: v.subscriptionUpdatedAt ?? undefined,
    quoteUpdatedAt: isListed && quote ? quote.timestamp : undefined,
    dataSource: v.source ?? undefined,
    registrarSlug: v.registrarSlug ?? undefined,
    exchange: v.exchange ?? undefined,
    rhpUrl: v.rhpUrl ?? undefined,
    drhpUrl: v.drhpUrl ?? undefined,
    freshIssueCr: v.freshIssueCr ?? undefined,
    ofsCr: v.ofsCr ?? undefined,
    ofsPercent: v.ofsPercent ?? undefined,
    sector: v.sector ?? undefined,
    peRatio: v.peRatio ?? undefined,
    listingGainPct: v.listingGainPct ?? undefined,
  };
}

/** Lifecycle order used for "all" lists: live issues first, then upcoming, closed, listed. */
const ORDER: Record<LiveMarketIpoItem['status'], number> = { Open: 0, Upcoming: 1, Closed: 2, Listed: 3 };

export class SupabaseIpoProvider implements IPODataProvider {
  name = 'Supabase (InvestorGain + BSE sync)';

  /**
   * All IPOs, stale-while-revalidate: a fresh copy (under 15 s) is returned as is; an older one
   * (under 5 min) is returned at once while a single background rebuild refreshes it.
   */
  async getAllIpos(): Promise<LiveMarketIpoItem[]> {
    const cached = shared.__ipolensIpoCache;
    const age = cached ? Date.now() - cached.at : Infinity;
    if (cached && age < CACHE_TTL_MS) return cached.items;
    if (cached && age < CACHE_MAX_STALE_MS) {
      void this.rebuild().catch(() => {});
      return cached.items;
    }
    return this.rebuild();
  }

  private rebuild(): Promise<LiveMarketIpoItem[]> {
    if (shared.__ipolensIpoBuild) return shared.__ipolensIpoBuild;
    const build = (async () => {
      // DRHP filings without an issue calendar stay in Supabase (for the DRHP analyst) but are not
      // IPOs anyone can bid on yet, so they are left out of the market lists.
      const views = (await IpoRepository.listView()).filter((v) => v.status !== 'Upcoming' || Boolean(v.openDate));
      const [quotes, ratings] = await Promise.all([
        loadQuotes(views.filter((v) => v.status === 'Listed').map((v) => v.symbol)),
        latestRatings(views.map((v) => v.symbol)).catch(() => new Map()),
      ]);
      const now = new Date();
      const items = views
        .map((v) => {
          const item = viewToLiveItem(v, quotes.get(v.symbol), now);
          const rating = ratings.get(v.symbol);
          return rating ? { ...item, drhpRating: rating } : item;
        })
        .sort((a, b) => {
          const s = ORDER[a.status] - ORDER[b.status];
          if (s !== 0) return s;
          // Upcoming: soonest first; everything else: most recent first.
          const ad = a.status === 'Listed' ? a.listingDate : a.openDate;
          const bd = b.status === 'Listed' ? b.listingDate : b.openDate;
          return a.status === 'Upcoming' ? ad.localeCompare(bd) : bd.localeCompare(ad);
        });
      shared.__ipolensIpoCache = { at: Date.now(), items };
      // GMP trend for every IPO not yet listed, ready before anyone opens it (one query).
      void IpoRepository.preloadGmpHistory(items.filter((i) => i.status !== 'Listed').map((i) => i.symbol)).catch(() => {});
      return items;
    })().finally(() => {
      shared.__ipolensIpoBuild = null;
    });
    shared.__ipolensIpoBuild = build;
    return build;
  }

  async getUpcomingIpos() {
    return (await this.getAllIpos()).filter((i) => i.status === 'Upcoming');
  }
  async getOpenIpos() {
    return (await this.getAllIpos()).filter((i) => i.status === 'Open');
  }
  async getClosedIpos() {
    return (await this.getAllIpos()).filter((i) => i.status === 'Closed');
  }
  async getListedIpos() {
    return (await this.getAllIpos()).filter((i) => i.status === 'Listed');
  }
  /** One IPO: from the shared list when it is fresh, else a direct lookup (no full rebuild). */
  async getIpoDetails(idOrSymbol: string) {
    const candidates = ipoSymbolCandidates(idOrSymbol);
    const cached = shared.__ipolensIpoCache;
    if (cached && Date.now() - cached.at < CACHE_MAX_STALE_MS) {
      const hit =
        candidates.map((c) => cached.items.find((i) => i.symbol === c)).find(Boolean) ||
        cached.items.find((i) => i.id === idOrSymbol);
      if (hit) {
        if (Date.now() - cached.at >= CACHE_TTL_MS) void this.rebuild().catch(() => {});
        return hit;
      }
    }
    // Fill the shared list in the background so the next click is served from memory.
    if (!shared.__ipolensIpoBuild) void this.rebuild().catch(() => {});
    const views = await IpoRepository.listView({ symbols: candidates });
    const view = candidates.map((c) => views.find((v) => v.symbol.toUpperCase() === c)).find(Boolean);
    if (!view) {
      const all = await this.getAllIpos();
      return all.find((i) => i.id === idOrSymbol) || null;
    }
    const quotes = view.status === 'Listed' ? await loadQuotes([view.symbol]) : new Map<string, Quote>();
    return viewToLiveItem(view, quotes.get(view.symbol), new Date());
  }
}

/**
 * Stored symbols to try for a requested one, best first: the canonical stored symbol (JIOPLAT,
 * the app's old ticker for Jio Platforms, is stored as JPL), then the symbol as given, then its
 * known aliases. The canonical symbol comes first so a stale placeholder row can never win.
 */
export function ipoSymbolCandidates(idOrSymbol: string): string[] {
  const clean = idOrSymbol.toUpperCase().trim();
  const canonical = getCanonicalSymbol(clean);
  return [...new Set([canonical, clean, ...(KNOWN_SYMBOL_ALIASES[clean] ?? [])].filter(Boolean))];
}

// ---------------------------------------------------------------------------
// Legacy NSE-shaped payloads (/api/ipos/live and /api/ipos/[symbol])
// ---------------------------------------------------------------------------

export { toLiveIpoSummary, toLiveIpoDetail } from '@/lib/ipo/detailMapper';
