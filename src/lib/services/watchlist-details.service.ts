import { IpoService } from '@/services/ipoService';
import { MarketDataService } from '@/lib/services/market-data.service';
import type { LiveMarketIpoItem } from '@/types/liveMarket';

/** What the watchlist shows for one saved symbol. Every figure comes from a stored or live source. */
export interface WatchlistEntry {
  symbol: string;
  companyName: string | null;
  /** The IPO record, when the symbol is an IPO IPOLENS tracks. */
  ipo: null | {
    status: LiveMarketIpoItem['status'];
    series: LiveMarketIpoItem['series'];
    priceBand: string | null;
    issuePrice: number | null;
    openDate: string | null;
    closeDate: string | null;
    listingDate: string | null;
    /** Times subscribed overall, when reported. */
    subscription: number | null;
    /** Grey market premium in ₹ (unofficial). Null when no quote exists. */
    gmp: number | null;
    gmpPercent: number | null;
    /** True when the GMP is IPOLENS's model estimate rather than a market quote. */
    gmpIsEstimate: boolean;
    gmpSource: string | null;
    gmpUpdatedAt: string | null;
  };
  /** Exchange quote (delayed), for listed IPOs and other listed stocks. */
  quote: null | {
    ltp: number;
    change: number;
    changePercent: number;
    asOf: string;
    provider: string;
  };
  /** Gain from the issue price to the last traded price, for listed IPOs. */
  gainSinceIssuePct: number | null;
}

const MAX_SYMBOLS = 50;
const validDate = (d: string | undefined | null) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? d : null);

function toIpo(ipo: LiveMarketIpoItem): NonNullable<WatchlistEntry['ipo']> {
  const issue = ipo.issuePrice || ipo.priceHigh || null;
  const quoted = ipo.hasGmpData !== false && !ipo.isAiPredictedGmp && (ipo.gmp ?? 0) !== 0;
  const estimated = Boolean(ipo.isAiPredictedGmp) && (ipo.gmp ?? 0) > 0;
  const showGmp = (quoted || estimated) && ipo.status !== 'Listed';
  return {
    status: ipo.status,
    series: ipo.series,
    priceBand: ipo.priceBand || null,
    issuePrice: issue && issue > 0 ? issue : null,
    openDate: validDate(ipo.openDate),
    closeDate: validDate(ipo.closeDate),
    listingDate: validDate(ipo.listingDate),
    subscription: ipo.currentSubscription > 0 ? ipo.currentSubscription : null,
    gmp: showGmp ? ipo.gmp : null,
    gmpPercent: showGmp ? ipo.gmpPercent : null,
    gmpIsEstimate: showGmp && estimated,
    gmpSource: showGmp ? ipo.gmpSource ?? null : null,
    gmpUpdatedAt: showGmp ? ipo.gmpUpdatedAt ?? null : null,
  };
}

/**
 * Enriches saved watchlist symbols with the IPO record (database) and a delayed exchange quote
 * (Upstox, then Yahoo Finance). Quotes are fetched only for symbols that trade: listed IPOs and
 * symbols that are not IPOs. An upcoming or open IPO has no market price yet, and its ticker may
 * belong to an unrelated listed company, so no quote is shown for it.
 */
export async function getWatchlistDetails(symbols: string[]): Promise<WatchlistEntry[]> {
  const list = [...new Set(symbols.map((s) => s.toUpperCase().trim()).filter(Boolean))].slice(0, MAX_SYMBOLS);
  const ipos = await Promise.all(list.map((s) => IpoService.getIpoDetails(s).catch(() => null)));

  const tradable = list.filter((s, i) => {
    const ipo = ipos[i];
    return !ipo || ipo.status === 'Listed' || ipo.isListed;
  });
  const quotes = tradable.length
    ? (await MarketDataService.getQuotes(tradable).catch(() => null))?.quotes ?? {}
    : {};

  return list.map((symbol, i) => {
    const rec = ipos[i];
    const q = tradable.includes(symbol) ? quotes[symbol] : undefined;
    const quote = q && q.ltp > 0
      ? { ltp: q.ltp, change: q.change, changePercent: q.changePercent, asOf: q.timestamp, provider: q.provider }
      : null;
    const ipo = rec ? toIpo(rec) : null;
    const gainSinceIssuePct =
      quote && ipo?.issuePrice ? Number((((quote.ltp - ipo.issuePrice) / ipo.issuePrice) * 100).toFixed(2)) : null;
    return { symbol, companyName: rec?.companyName ?? null, ipo, quote, gainSinceIssuePct };
  });
}
