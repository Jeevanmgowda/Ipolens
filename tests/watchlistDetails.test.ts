import { describe, it, expect, vi, beforeEach } from 'vitest';

const ipoBySymbol = vi.hoisted(() => new Map<string, Record<string, unknown>>());
const quoteCalls = vi.hoisted(() => ({ symbols: [] as string[][] }));

vi.mock('@/services/ipoService', () => ({
  IpoService: { getIpoDetails: vi.fn(async (s: string) => ipoBySymbol.get(s) ?? null) },
}));

vi.mock('@/lib/services/market-data.service', () => ({
  MarketDataService: {
    getQuotes: vi.fn(async (symbols: string[]) => {
      quoteCalls.symbols.push(symbols);
      const quotes: Record<string, unknown> = {};
      for (const s of symbols) {
        if (s === 'NOSUCH') continue;
        quotes[s] = { symbol: s, ltp: 500, change: 5, changePercent: 1.01, timestamp: '2026-12-04T10:00:00Z', provider: 'upstox' };
      }
      return { quotes, provider: 'upstox' };
    }),
  },
}));

import { getWatchlistDetails } from '@/lib/services/watchlist-details.service';

const ipo = (over: Record<string, unknown>) => ({
  symbol: 'X',
  companyName: 'X Ltd',
  status: 'Open',
  series: 'EQ',
  priceBand: '₹380 – ₹400',
  priceLow: 380,
  priceHigh: 400,
  openDate: '2026-12-03',
  closeDate: '2026-12-07',
  listingDate: '2026-12-10',
  gmp: 40,
  gmpPercent: 10,
  currentSubscription: 2.5,
  hasGmpData: true,
  gmpSource: 'InvestorGain',
  gmpUpdatedAt: '2026-12-04T09:00:00Z',
  ...over,
});

describe('getWatchlistDetails', () => {
  beforeEach(() => {
    ipoBySymbol.clear();
    quoteCalls.symbols = [];
  });

  it('shows an open IPO with its GMP and no market price', async () => {
    ipoBySymbol.set('OPENCO', ipo({ symbol: 'OPENCO', companyName: 'Open Co Ltd' }));
    const [item] = await getWatchlistDetails(['openco']);
    expect(item.symbol).toBe('OPENCO');
    expect(item.quote).toBeNull();
    expect(item.ipo?.gmp).toBe(40);
    expect(item.ipo?.gmpIsEstimate).toBe(false);
    expect(item.ipo?.subscription).toBe(2.5);
    expect(quoteCalls.symbols).toEqual([]);
  });

  it('labels a model GMP as an estimate', async () => {
    ipoBySymbol.set('EST', ipo({ symbol: 'EST', isAiPredictedGmp: true, gmp: 25 }));
    const [item] = await getWatchlistDetails(['EST']);
    expect(item.ipo?.gmp).toBe(25);
    expect(item.ipo?.gmpIsEstimate).toBe(true);
  });

  it('quotes a listed IPO and measures the gain from its issue price', async () => {
    ipoBySymbol.set('LISTCO', ipo({ symbol: 'LISTCO', status: 'Listed', isListed: true, issuePrice: 400 }));
    const [item] = await getWatchlistDetails(['LISTCO']);
    expect(item.quote?.ltp).toBe(500);
    expect(item.gainSinceIssuePct).toBe(25);
    // GMP no longer applies once a stock trades.
    expect(item.ipo?.gmp).toBeNull();
  });

  it('quotes a symbol that is not an IPO, and reports none for an unknown one', async () => {
    const items = await getWatchlistDetails(['RELIANCE', 'NOSUCH']);
    expect(quoteCalls.symbols).toEqual([['RELIANCE', 'NOSUCH']]);
    expect(items[0].ipo).toBeNull();
    expect(items[0].quote?.ltp).toBe(500);
    expect(items[1].quote).toBeNull();
  });
});
