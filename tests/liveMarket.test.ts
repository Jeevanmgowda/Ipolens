import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { IpoService } from '../src/services/ipoService';
import { MarketService } from '../src/services/marketService';
import { GmpService } from '../src/services/gmpService';
import { SubscriptionService } from '../src/services/subscriptionService';
import { MockMarketProvider, UpstoxProvider } from '../src/services/marketDataProvider';
import { MockIPOProvider, NSEIPOProvider } from '../src/services/ipoDataProvider';
import type { LiveMarketIpoItem } from '../src/types/liveMarket';
import {
  iposTable,
  ipoSubscriptionsTable,
  ipoGmpHistoryTable,
  marketQuotesTable,
  marketOhlcTable,
  marketWatchlistTable,
} from '../src/db/schema';

describe('Live Market Feature Test Suite', () => {
  const originalEnv = process.env.USE_MOCK_MARKET_DATA;

  beforeEach(() => {
    process.env.USE_MOCK_MARKET_DATA = 'true';
  });

  afterEach(() => {
    process.env.USE_MOCK_MARKET_DATA = originalEnv;
    vi.restoreAllMocks();
  });

  describe('Database Schema Extensions', () => {
    it('should define all required Live Market tables in Drizzle schema', () => {
      expect(iposTable).toBeDefined();
      expect(ipoSubscriptionsTable).toBeDefined();
      expect(ipoGmpHistoryTable).toBeDefined();
      expect(marketQuotesTable).toBeDefined();
      expect(marketOhlcTable).toBeDefined();
      expect(marketWatchlistTable).toBeDefined();
    });
  });

  describe('Mock Data Provider & Free-Development Mode', () => {
    it('should generate realistic mock market quotes with Indian market constraints', async () => {
      const mockMarket = new MockMarketProvider();
      const quote = await mockMarket.getQuote('DEMOTECH');

      expect(quote).toBeDefined();
      expect(quote.symbol).toBe('DEMOTECH');
      expect(quote.ltp).toBeGreaterThan(0);
      expect(quote.high).toBeGreaterThanOrEqual(quote.low);
      expect(quote.volume).toBeGreaterThan(0);
      expect(quote.isMock).toBe(true);
      expect(quote.timestamp).toBeTruthy();
    });

    it('should generate multi-timeframe OHLC candle bars with consistent math', async () => {
      const mockMarket = new MockMarketProvider();
      const timeframes = ['1m', '5m', '15m', '30m', '1H', '1D', '1W', '1M'] as const;

      for (const tf of timeframes) {
        const candles = await mockMarket.getOhlc('DEMOTECH', tf);
        expect(candles.length).toBeGreaterThan(0);

        for (const candle of candles) {
          expect(candle.timestamp).toBeGreaterThan(0);
          expect(candle.high).toBeGreaterThanOrEqual(candle.low);
          expect(candle.high).toBeGreaterThanOrEqual(Math.min(candle.open, candle.close));
          expect(candle.low).toBeLessThanOrEqual(Math.max(candle.open, candle.close));
          expect(candle.volume).toBeGreaterThanOrEqual(0);
        }
      }
    });

    it('should provide realistic demo IPO data matching specifications', async () => {
      const mockIpo = new MockIPOProvider();
      const all = await mockIpo.getAllIpos();
      expect(all.length).toBeGreaterThanOrEqual(6);

      const demoTech = all.find((i) => i.symbol === 'DEMOTECH');
      expect(demoTech).toBeDefined();
      expect(demoTech?.priceBand).toContain('450');
      expect(demoTech?.lotSize).toBe(31);
      expect(demoTech?.retailSubscription).toBeCloseTo(8.42, 1);
      expect(demoTech?.niiSubscription).toBeCloseTo(14.62, 1);
      expect(demoTech?.qibSubscription).toBeCloseTo(21.37, 1);
      expect(demoTech?.gmp).toBe(72);
    });
  });

  describe('Upstox API Provider Abstraction & Fallback Resiliency', () => {
    it('should fallback cleanly to mock data when Upstox credentials are blank', async () => {
      delete process.env.UPSTOX_CLIENT_ID;
      delete process.env.UPSTOX_ACCESS_TOKEN;

      const upstox = new UpstoxProvider();
      expect(upstox.isAvailable()).toBe(false);

      // Quote fallback
      const quote = await upstox.getQuote('SWIGGY');
      expect(quote).toBeDefined();
      expect(quote.symbol).toBe('SWIGGY');
      expect(quote.isMock).toBe(true);

      // OHLC fallback
      const ohlc = await upstox.getOhlc('SWIGGY', '1D');
      expect(ohlc.length).toBeGreaterThan(0);
    });
  });

  describe('GMP Service & SEBI Disclaimers', () => {
    it('should calculate GMP trends with timeframe filtering (1D, 7D, 1M, All)', () => {
      const timeframes = ['1D', '7D', '1M', 'All'] as const;

      for (const tf of timeframes) {
        const res = GmpService.getGmpHistory('DEMOTECH', 'Demo Technologies Ltd', 72, 475, tf);
        expect(res.symbol).toBe('DEMOTECH');
        expect(res.timeframe).toBe(tf);
        expect(res.history.length).toBeGreaterThan(0);
        expect(res.highestGmp).toBeGreaterThanOrEqual(res.lowestGmp);
        expect(res.disclaimer).toContain('unofficial');
        expect(res.disclaimer).toContain('Grey Market Premium');

        // Verify data points have valid timestamps
        for (const pt of res.history) {
          expect(pt.date).toBeTruthy();
          expect(typeof pt.gmp).toBe('number');
        }
      }
    });
  });

  describe('Subscription Service & Category Calculations', () => {
    it('should calculate exact multiples and visual progress statistics', () => {
      const sub = SubscriptionService.getSubscriptionDetails(
        'DEMOTECH',
        'Demo Technologies Ltd',
        13.82,
        8.42,
        14.62,
        21.37,
        1.25
      );

      expect(sub.symbol).toBe('DEMOTECH');
      expect(sub.retail).toBe(8.42);
      expect(sub.nii).toBe(14.62);
      expect(sub.qib).toBe(21.37);
      expect(sub.employee).toBe(1.25);
      expect(sub.total).toBe(13.82);
      expect(sub.totalSharesBid).toBeGreaterThan(0);
    });
  });

  describe('Market Service & Market Hours Detection', () => {
    it('should correctly report IST market hours status (OPEN / CLOSED)', () => {
      const status = MarketService.getMarketStatus();
      expect(['OPEN', 'CLOSED']).toContain(status);
    });

    it('should retrieve quotes and OHLC through unified service facade', async () => {
      const quote = await MarketService.getQuote('BAJAJHFL');
      expect(quote).toBeDefined();
      expect(quote.symbol).toBe('BAJAJHFL');
      expect(quote.ltp).toBeGreaterThan(0);

      const ohlc = await MarketService.getOhlc('BAJAJHFL', '1D');
      expect(ohlc.length).toBeGreaterThan(0);
    });
  });

  describe('IPO Service Facade & Overview Analytics', () => {
    it('should return complete Live Market Overview with 5 summary counters', async () => {
      const overview = await IpoService.getOverview();

      expect(overview.success).toBe(true);
      expect(overview.overview.upcomingCount).toBeGreaterThanOrEqual(0);
      expect(overview.overview.openCount).toBeGreaterThanOrEqual(0);
      expect(overview.overview.closingSoonCount).toBeGreaterThanOrEqual(0);
      expect(overview.overview.recentlyListedCount).toBeGreaterThanOrEqual(0);
      expect(overview.overview.totalTrackedCount).toBeGreaterThanOrEqual(
        overview.overview.upcomingCount + overview.overview.openCount + overview.overview.recentlyListedCount
      );
      expect(overview.marketStatus).toBeDefined();
      expect(overview.connectionStatus).toBe('DEMO');
      expect(overview.isMock).toBe(true);
    });

    it('should categorize IPOs into Upcoming, Open, Closed, and Listed tabs', async () => {
      const upcoming = await IpoService.getUpcomingIpos();
      const open = await IpoService.getOpenIpos();
      const closed = await IpoService.getClosedIpos();
      const listed = await IpoService.getListedIpos();

      expect(Array.isArray(upcoming)).toBe(true);
      expect(Array.isArray(open)).toBe(true);
      expect(Array.isArray(closed)).toBe(true);
      expect(Array.isArray(listed)).toBe(true);

      for (const item of open) {
        expect(item.status).toBe('Open');
        expect(item.retailSubscription).toBeDefined();
      }

      for (const item of listed) {
        expect(item.status).toBe('Listed');
        expect(item.currentPrice).toBeGreaterThan(0);
      }
    });

    it('should return subscription details for an IPO', async () => {
      const sub = await IpoService.getSubscription('DEMOTECH');
      expect(sub).toBeDefined();
      expect(sub?.retail).toBeCloseTo(8.42, 1);
    });

    it('should return GMP and GMP history with official disclaimer', async () => {
      const gmp = await IpoService.getGmp('DEMOTECH');
      expect(gmp).toBeDefined();
      expect(gmp?.gmp).toBe(72);
      expect(gmp?.disclaimer).toContain('unofficial');

      const history = await IpoService.getGmpHistory('DEMOTECH', '7D');
      expect(history).toBeDefined();
      expect(history?.history.length).toBeGreaterThan(0);
    });

    it('should provide notification-ready market alerts', () => {
      const alerts = IpoService.getAlerts();
      expect(alerts.length).toBeGreaterThan(0);
      for (const alert of alerts) {
        expect(alert.id).toBeTruthy();
        expect(alert.title).toBeTruthy();
        expect(alert.message).toBeTruthy();
        expect(alert.type).toBeDefined();
      }
    });
  });

  describe('Mode Switching: USE_MOCK_MARKET_DATA=false', () => {
    it('should switch provider gracefully without error when mock mode is disabled', async () => {
      process.env.USE_MOCK_MARKET_DATA = 'false';
      expect(IpoService.isMockMode()).toBe(false);

      const overview = await IpoService.getOverview();
      expect(overview.success).toBe(true);
      expect(overview.connectionStatus).toBe('LIVE');
      expect(overview.isMock).toBe(false);
    });
  });

  describe('Bidding Cutoff & Closed / Past Tab Routing Enforcement', () => {
    it('should route any IPO whose bidding has closed into Closed/Past tab and never Upcoming/Open', async () => {
      const nseProvider = new NSEIPOProvider();
      const closedHdfp: LiveMarketIpoItem = {
        id: 'hdfp',
        symbol: 'HDFP',
        companyName: 'HD Fire Protect Limited',
        status: 'Closed',
        series: 'EQ',
        priceBand: '₹258 – ₹271',
        priceLow: 258,
        priceHigh: 271,
        lotSize: 55,
        issueSize: '₹285 Cr',
        openDate: '13-Oct-2026',
        closeDate: '15-Oct-2026',
        allotmentDate: '16-Oct-2026',
        listingDate: 'TBD',
        registrar: 'Link Intime India Pvt Ltd',
        gmp: 60,
        gmpPercent: 22.14,
        currentSubscription: 0,
        retailSubscription: 0,
        niiSubscription: 0,
        qibSubscription: 0,
        remainingTime: 'Bidding Closed',
      };
      vi.spyOn(nseProvider, 'getAllIpos').mockResolvedValue([closedHdfp]);
      const all = await nseProvider.getAllIpos();

      const upcoming = await nseProvider.getUpcomingIpos();
      const open = await nseProvider.getOpenIpos();
      const closed = await nseProvider.getClosedIpos();

      // Verify for ALL IPOs: if bidding is closed, status must be Closed or Listed
      // and it must never appear in Upcoming or Open
      for (const ipo of all) {
        if (ipo.remainingTime === 'Bidding Closed' || ipo.status === 'Closed') {
          expect(['Closed', 'Listed']).toContain(ipo.status);
          expect(upcoming.some((u) => u.symbol === ipo.symbol)).toBe(false);
          expect(open.some((o) => o.symbol === ipo.symbol)).toBe(false);
          if (ipo.status === 'Closed') {
            expect(closed.some((c) => c.symbol === ipo.symbol)).toBe(true);
          }
        }
      }

      // Deterministic cutoff verification independent of live feed contents
      const { isBiddingClosed, resolveIpoLifecycleStatus } = await import('../src/lib/utils/ipoDateUtils');
      expect(isBiddingClosed('15-Oct-2020')).toBe(true);
      expect(resolveIpoLifecycleStatus('13-Oct-2020', '15-Oct-2020', false)).toBe('Closed');
      expect(resolveIpoLifecycleStatus('13-Oct-2020', '15-Oct-2020', true, '21-Oct-2020')).toBe('Listed');
    });

    it('should accurately resolve effective status in IpoCategoriesTabs helper', async () => {
      const { getEffectiveIpoStatus } = await import('../src/components/live-market/IpoCategoriesTabs');

      // Test closed by remainingTime
      expect(getEffectiveIpoStatus({ status: 'Upcoming', remainingTime: 'Bidding Closed' } as never)).toBe('closed');
      expect(getEffectiveIpoStatus({ status: 'Open', remainingTime: 'Bidding Closed' } as never)).toBe('closed');
      expect(getEffectiveIpoStatus({ status: 'Closed', remainingTime: 'Bidding Closed' } as never)).toBe('closed');

      // Test active/open
      expect(getEffectiveIpoStatus({ status: 'Open', remainingTime: '2 Days, 4 Hours' } as never)).toBe('open');

      // Test true upcoming
      expect(getEffectiveIpoStatus({ status: 'Upcoming', remainingTime: 'Opens 06-Nov-2026' } as never)).toBe('upcoming');

      // Test listed
      expect(getEffectiveIpoStatus({ status: 'Listed', remainingTime: 'Listed on Exchange' } as never)).toBe('listed');
    });

    it('keeps an IPO open on its close day until the 5:00 PM IST cutoff', async () => {
      const { getEffectiveIpoStatus } = await import('../src/components/live-market/IpoCategoriesTabs');
      const ipo = (closeDate: string) =>
        ({ symbol: 'TESTCO', status: 'Closed', remainingTime: 'Bidding Closed', openDate: '2026-12-01', closeDate }) as never;
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2026-12-03T09:00:00Z')); // 2:30 PM IST on close day
        expect(getEffectiveIpoStatus(ipo('2026-12-03'))).toBe('open');
        expect(getEffectiveIpoStatus(ipo('03-Dec-2026'))).toBe('open');
        vi.setSystemTime(new Date('2026-12-03T11:31:00Z')); // 5:01 PM IST
        expect(getEffectiveIpoStatus(ipo('2026-12-03'))).toBe('closed');
        expect(getEffectiveIpoStatus(ipo('03-Dec-2026'))).toBe('closed');
      } finally {
        vi.useRealTimers();
      }
    });

    it('re-requests replaced items missing their recent quote instead of skipping solely by timestamp', async () => {
      const { applyQuoteToItem, selectSymbolsToFetch } = await import('@/hooks/useLiveIpoQuotes');
      const now = 1_000_000;
      const q = {
        ltp: 150,
        previousClose: 140,
        change: 10,
        changePercent: 7.14,
        volume: 5000,
        timestamp: '2026-12-02T10:00:00.000Z',
      };
      const baseItem = { symbol: 'ALPHA', status: 'Listed' } as LiveMarketIpoItem;
      const itemWithQuote = applyQuoteToItem(baseItem, q);
      const replacedStaleItem = { symbol: 'ALPHA', status: 'Listed', currentPrice: 145 } as LiveMarketIpoItem;
      const noQuoteItem = { symbol: 'BETA', status: 'Listed' } as LiveMarketIpoItem;

      const cache = new Map([
        ['ALPHA', { at: now - 5_000, quote: q }],
        ['BETA', { at: now - 5_000, quote: null }],
      ]);

      // ALPHA keeps its quote -> skipped; BETA had no quote -> requested.
      expect(
        selectSymbolsToFetch(
          ['ALPHA', 'BETA'],
          new Map([
            ['ALPHA', itemWithQuote],
            ['BETA', noQuoteItem],
          ]),
          cache,
          now
        )
      ).toEqual(['BETA']);

      // Category refresh replaced ALPHA with stale item lacking q -> requested again despite recent timestamp.
      expect(
        selectSymbolsToFetch(
          ['ALPHA', 'BETA'],
          new Map([
            ['ALPHA', replacedStaleItem],
            ['BETA', noQuoteItem],
          ]),
          cache,
          now
        )
      ).toEqual(['ALPHA', 'BETA']);
    });

    it('refreshes merged name mappings in IpoDedupeIndex while keeping explicit symbol aliases', async () => {
      const { IpoDedupeIndex } = await import('@/lib/utils/ipoDeduplication');
      const index = new IpoDedupeIndex();

      index.add(0, 'SHREESGI', 'Alpha Legacy Ventures Ltd');
      expect(index.findMatch('SHREESIDHI', 'Unrelated Name')).toBe(0);
      expect(index.findMatch('OTHER', 'Alpha Legacy Ventures Corp')).toBe(0);

      // Update merged record at idx 0 to its newer canonical symbol and company name.
      index.add(0, 'SHREESIDHI', 'Beta Modern Infra Ltd');

      // Obsolete normalized/long name no longer matches idx 0.
      expect(index.findMatch('OTHER', 'Alpha Legacy Ventures Ltd')).toBe(-1);
      expect(index.findMatch('OTHER', 'Alpha Legacy Ventures Global')).toBe(-1);

      // Current name and explicit symbol aliases both still resolve to idx 0.
      expect(index.findMatch('OTHER', 'Beta Modern Infra Ltd')).toBe(0);
      expect(index.findMatch('OTHER', 'Beta Modern Infra Enterprises')).toBe(0);
      expect(index.findMatch('SHREESGI', 'Different Name')).toBe(0);
      expect(index.findMatch('SHREESIDHI', 'Different Name')).toBe(0);
    });

    it('patchCachedQuotes only applies newer timestamps or items without a timestamp', async () => {
      const { clearSupabaseIpoCache, patchCachedQuotes } = await import('@/services/supabaseIpoProvider');
      const g = globalThis as unknown as {
        __ipolensIpoCache?: { at: number; items: LiveMarketIpoItem[] } | null;
      };
      const items: LiveMarketIpoItem[] = [
        {
          id: 'newer_kept',
          symbol: 'NEWER',
          companyName: 'Newer Ltd',
          status: 'Listed',
          series: 'EQ',
          priceBand: '100',
          priceLow: 100,
          priceHigh: 100,
          lotSize: 1,
          issueSize: '10 Cr',
          openDate: '2026-01-01',
          closeDate: '2026-01-03',
          allotmentDate: '2026-01-06',
          listingDate: '2026-01-08',
          registrar: '',
          gmp: 0,
          gmpPercent: 0,
          currentSubscription: 0,
          retailSubscription: 0,
          niiSubscription: 0,
          qibSubscription: 0,
          remainingTime: 'Listed',
          isListed: true,
          currentPrice: 250,
          previousClose: 240,
          dayChange: 10,
          dayChangePercent: 4.17,
          volume: 1000,
          quoteUpdatedAt: '2026-12-02T10:30:00.000Z',
        },
        {
          id: 'notimestamp',
          symbol: 'NOTS',
          companyName: 'No Timestamp Ltd',
          status: 'Listed',
          series: 'EQ',
          priceBand: '100',
          priceLow: 100,
          priceHigh: 100,
          lotSize: 1,
          issueSize: '10 Cr',
          openDate: '2026-01-01',
          closeDate: '2026-01-03',
          allotmentDate: '2026-01-06',
          listingDate: '2026-01-08',
          registrar: '',
          gmp: 0,
          gmpPercent: 0,
          currentSubscription: 0,
          retailSubscription: 0,
          niiSubscription: 0,
          qibSubscription: 0,
          remainingTime: 'Listed',
          isListed: true,
        },
      ];
      g.__ipolensIpoCache = { at: Date.now(), items };
      try {
        // Older or equal timestamp must not overwrite NEWER; NOTS without timestamp is updated.
        patchCachedQuotes({
          NEWER: { ltp: 200, previousClose: 190, change: 10, changePercent: 5, volume: 500, timestamp: '2026-12-02T10:20:00.000Z' },
          NOTS: { ltp: 120, previousClose: 110, change: 10, changePercent: 9.09, volume: 800, timestamp: '2026-12-02T10:25:00.000Z' },
        });
        expect(g.__ipolensIpoCache.items[0].currentPrice).toBe(250);
        expect(g.__ipolensIpoCache.items[0].quoteUpdatedAt).toBe('2026-12-02T10:30:00.000Z');
        expect(g.__ipolensIpoCache.items[1].currentPrice).toBe(120);
        expect(g.__ipolensIpoCache.items[1].quoteUpdatedAt).toBe('2026-12-02T10:25:00.000Z');

        // Strictly newer timestamp updates NEWER.
        patchCachedQuotes({
          NEWER: { ltp: 260, previousClose: 240, change: 20, changePercent: 8.33, volume: 1200, timestamp: '2026-12-02T10:35:00.000Z' },
        });
        expect(g.__ipolensIpoCache.items[0].currentPrice).toBe(260);
        expect(g.__ipolensIpoCache.items[0].quoteUpdatedAt).toBe('2026-12-02T10:35:00.000Z');
      } finally {
        clearSupabaseIpoCache({ hard: true });
      }
    });
  });
});
