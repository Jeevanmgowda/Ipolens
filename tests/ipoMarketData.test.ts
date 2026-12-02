import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { IpoRepository } from '@/lib/repositories/ipo.repository';
import { clearMarketDataCaches, fetchChart, getCandles, getIpoChart, getLiveQuote, getLiveQuotes } from '@/lib/market/ipoMarketData';
import { clearSupabaseIpoCache } from '@/services/supabaseIpoProvider';
import { GET as quotesRoute } from '@/app/api/ipos/quotes/route';
import { MarketService } from '@/services/marketService';
import { createTestDatabase } from './helpers/testDb';

const day = (iso: string) => Math.floor(new Date(`${iso}T09:15:00+05:30`).getTime() / 1000);

function chart(price: number, closes: number[], dates: string[]) {
  return {
    chart: {
      result: [
        {
          meta: { regularMarketPrice: price, regularMarketVolume: 1234, currency: 'INR', fiftyTwoWeekHigh: 150, fiftyTwoWeekLow: 90 },
          timestamp: dates.map(day),
          indicators: { quote: [{ open: closes, high: closes, low: closes, close: closes, volume: closes.map(() => 10) }] },
        },
      ],
    },
  };
}

const seed = (symbol: string, exchange: string, extra: Record<string, unknown> = {}) =>
  IpoRepository.upsert({
    id: `ig_${symbol}`,
    symbol,
    companyName: `${symbol} Limited`,
    series: exchange.includes('SME') ? 'SME' : 'EQ',
    priceLow: 95,
    priceHigh: 100,
    lotSize: 100,
    issueSizeCr: 50,
    freshIssueCr: null,
    ofsCr: null,
    openDate: '2026-10-01',
    closeDate: '2026-10-03',
    allotmentDate: '2026-10-06',
    listingDate: '2026-10-08',
    registrar: null,
    registrarSlug: null,
    exchange,
    issuePrice: 100,
    listingPrice: 110,
    source: 'InvestorGain',
    extra: {},
    ...extra,
  });

describe('Live market data for stored IPOs', () => {
  let close: () => Promise<void>;
  let requested: string[];

  beforeEach(async () => {
    ({ close } = await createTestDatabase());
    clearMarketDataCaches();
    clearSupabaseIpoCache({ hard: true });
    requested = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requested.push(url);
        const ticker = decodeURIComponent(url.split('/chart/')[1].split('?')[0]);
        const body: Record<string, unknown> = {
          'SMEONE-SM.NS': chart(120, [100, 110, 115, 120], ['2026-10-07', '2026-10-08', '2026-11-26', '2026-11-27']),
          'MAINCO.NS': chart(205, [190, 200, 205], ['2026-11-25', '2026-11-26', '2026-11-27']),
        };
        return body[ticker]
          ? new Response(JSON.stringify(body[ticker]), { status: 200 })
          : new Response('{"chart":{"result":null}}', { status: 404 });
      })
    );
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await close();
  });

  it('finds the NSE SME ticker from the stored exchange and computes the day change', async () => {
    await seed('SMEONE', 'NSE SME');
    const q = (await getLiveQuote('SMEONE'))!;
    expect(q.ticker).toBe('SMEONE-SM.NS');
    expect(q.ltp).toBe(120);
    expect(q.previousClose).toBe(115);
    expect(q.change).toBe(5);
    expect(requested[0]).toContain('SMEONE-SM.NS');
  });

  it('returns null rather than a made-up price when the exchange has no data', async () => {
    await seed('GHOST', 'BSE SME');
    expect(await getLiveQuote('GHOST')).toBeNull();
    await expect(MarketService.getQuote('GHOST')).rejects.toThrow(/No live market data/);
    expect(await MarketService.getOhlc('GHOST', '1D')).toEqual([]);
  });

  it('charts only the trading since listing, with issue/listing price from Supabase', async () => {
    await seed('SMEONE', 'NSE SME');
    const c = (await getIpoChart('SMEONE', '3mo'))!;
    expect(c.points.map((p) => p.price)).toEqual([110, 115, 120]); // 2026-10-07 is before listing
    expect(c.issuePrice).toBe(100);
    expect(c.listingPrice).toBe(110);
    expect(c.gainVsIssuePct).toBe(20);
    expect(c.source).toBe('Yahoo Finance');
  });

  it('returns real daily candles', async () => {
    await seed('MAINCO', 'BSE, NSE');
    const candles = await getCandles('MAINCO', '1D');
    expect(candles.map((k) => k.close)).toEqual([190, 200, 205]);
  });

  it('quotes endpoint only serves listed IPOs (no open proxy)', async () => {
    await seed('MAINCO', 'BSE, NSE');
    const res = await quotesRoute(new Request('http://localhost/api/ipos/quotes?symbols=MAINCO,RELIANCE'));
    const json = await res.json();
    expect(Object.keys(json.quotes)).toEqual(['MAINCO']);
    expect(requested.some((u) => u.includes('RELIANCE'))).toBe(false);
    expect((await getLiveQuotes([])).constructor).toBe(Object);
  });

  it('does not negative-cache transient upstream failures so retries recover immediately', async () => {
    await seed('RETRYCO', 'BSE, NSE');
    let fail = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requested.push(url);
        if (fail) throw new Error('ETIMEDOUT');
        const ticker = decodeURIComponent(url.split('/chart/')[1].split('?')[0]);
        if (ticker === 'RETRYCO.NS') {
          return new Response(
            JSON.stringify(chart(310, [300, 305, 310], ['2026-11-25', '2026-11-26', '2026-11-27'])),
            { status: 200 }
          );
        }
        return new Response('{"chart":{"result":null}}', { status: 404 });
      })
    );

    expect(await getCandles('RETRYCO', '1D')).toEqual([]);
    fail = false;
    const recovered = await getCandles('RETRYCO', '1D');
    expect(recovered.map((c) => c.close)).toEqual([300, 305, 310]);
  }, 15000);

  it('retries after company-name search failure, but negative-caches when search succeeds with no ticker', async () => {
    await seed('SEARCHFAIL', 'NSE', { companyName: 'Acme Search Ltd' });
    await seed('NOMATCH', 'NSE', { companyName: 'Unknown Nothing Ltd' });

    let searchFails = true;
    let searchMissCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/v1/finance/search')) {
          if (url.includes('Acme')) {
            if (searchFails) return new Response('upstream busy', { status: 503 });
            return new Response(
              JSON.stringify({
                quotes: [{ symbol: 'ACMEIND.NS', quoteType: 'EQUITY', shortname: 'Acme Search India' }],
              }),
              { status: 200 }
            );
          }
          searchMissCalls++;
          return new Response(JSON.stringify({ quotes: [] }), { status: 200 });
        }
        const ticker = decodeURIComponent(url.split('/chart/')[1].split('?')[0]);
        if (ticker === 'ACMEIND.NS') {
          return new Response(
            JSON.stringify(chart(250, [240, 245, 250], ['2026-11-25', '2026-11-26', '2026-11-27'])),
            { status: 200 }
          );
        }
        return new Response('{"chart":{"result":null}}', { status: 404 });
      })
    );

    // Search failure must not negative-cache: second call recovers once search succeeds.
    expect(await fetchChart('SEARCHFAIL', '1d', '1y')).toBeNull();
    searchFails = false;
    const recovered = await fetchChart('SEARCHFAIL', '1d', '1y');
    expect(recovered?.ticker).toBe('ACMEIND.NS');

    // Successful search with no matching ticker must negative-cache for 5 minutes.
    expect(await fetchChart('NOMATCH', '1d', '1y')).toBeNull();
    expect(searchMissCalls).toBe(1);
    expect(await fetchChart('NOMATCH', '1d', '1y')).toBeNull();
    expect(searchMissCalls).toBe(1);
  });

  it('bounds sequential candidate timeouts within the enclosing fetchChart deadline', async () => {
    await seed('SLOWCO', 'BSE, NSE', { companyName: 'Slow Company Ltd' });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const timeoutSpies: number[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      timeoutSpies.push(ms);
      const controller = new AbortController();
      setTimeout(() => {
        controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      }, ms);
      return controller.signal;
    });

    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        requestedUrls.push(url);
        return new Promise<Response>((_resolve, reject) => {
          const sig = init?.signal;
          if (!sig) return;
          if (sig.aborted) {
            reject(sig.reason);
            return;
          }
          sig.addEventListener('abort', () => reject(sig.reason), { once: true });
        });
      })
    );

    try {
      const t0 = Date.now();
      let finishedAt = 0;
      const pending = fetchChart('SLOWCO', '1d', '1y').then((r) => {
        finishedAt = Date.now();
        return r;
      });
      await vi.advanceTimersByTimeAsync(15_000);
      const result = await pending;
      const elapsedMs = finishedAt - t0;

      expect(result).toBeNull();
      // 2 candidates (SLOWCO.NS, SLOWCO.BO) with retries: 0 + bounded search within 7000ms total deadline.
      expect(elapsedMs).toBeLessThanOrEqual(7000);
      expect(requestedUrls.filter((u) => u.includes('/chart/'))).toHaveLength(2);
      expect(timeoutSpies.every((ms) => ms <= 3000)).toBe(true);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it('bounds stalled IpoRepository.getBySymbol lookups within the fetchChart deadline without poisoning caches', async () => {
    await seed('HANGDB', 'NSE SME', { companyName: 'Hang DB Ltd' });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requested.push(url);
        const ticker = decodeURIComponent(url.split('/chart/')[1].split('?')[0]);
        if (ticker === 'HANGDB-SM.NS') {
          return new Response(
            JSON.stringify(chart(150, [140, 145, 150], ['2026-11-25', '2026-11-26', '2026-11-27'])),
            { status: 200 }
          );
        }
        return new Response('{"chart":{"result":null}}', { status: 404 });
      })
    );
    const getBySymbolSpy = vi
      .spyOn(IpoRepository, 'getBySymbol')
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            setTimeout(() => res(null), 10_000);
          })
      );

    try {
      const t0 = Date.now();
      let finishedAt = 0;
      const pending = fetchChart('HANGDB', '1d', '1y').then((r) => {
        finishedAt = Date.now();
        return r;
      });
      await vi.advanceTimersByTimeAsync(7_000);
      const first = await pending;
      expect(first).toBeNull();
      expect(finishedAt - t0).toBeLessThanOrEqual(7_000);

      // Drain the stalled DB timer, then verify the next call retries DB resolution and succeeds.
      await vi.advanceTimersByTimeAsync(3_500);
      const second = await fetchChart('HANGDB', '1d', '1y');
      expect(second?.ticker).toBe('HANGDB-SM.NS');
      expect(getBySymbolSpy).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it('rejects stalled response bodies within timeoutMs for both chart requests and fallback searches', async () => {
    await seed('BODYHANG', 'BSE, NSE', { companyName: 'Body Hang Ltd' });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    let stallResponses = true;
    const stalledResponse = () =>
      ({
        ok: true,
        status: 200,
        body: { cancel: vi.fn(() => Promise.resolve()) },
        text: () => new Promise<string>(() => {}),
      }) as unknown as Response;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requested.push(url);
        if (url.includes('/v1/finance/search')) {
          if (stallResponses) return stalledResponse();
          return new Response(
            JSON.stringify({ quotes: [{ symbol: 'BODYHANGIND.NS', quoteType: 'EQUITY', shortname: 'Body Hang India' }] }),
            { status: 200 }
          );
        }
        const ticker = decodeURIComponent(url.split('/chart/')[1].split('?')[0]);
        if (stallResponses && ticker === 'BODYHANG.NS') {
          return stalledResponse();
        }
        if (!stallResponses && ticker === 'BODYHANGIND.NS') {
          return new Response(
            JSON.stringify(chart(210, [200, 205, 210], ['2026-11-25', '2026-11-26', '2026-11-27'])),
            { status: 200 }
          );
        }
        return new Response('{"chart":{"result":null}}', { status: 404 });
      })
    );

    try {
      const t0 = Date.now();
      let finishedAt = 0;
      const pending = fetchChart('BODYHANG', '1d', '1y').then((r) => {
        finishedAt = Date.now();
        return r;
      });
      await vi.advanceTimersByTimeAsync(7_000);
      const first = await pending;
      expect(first).toBeNull();
      // BODYHANG.NS body stall (~3000ms) + BODYHANG.BO 404 + search body stall (~3000ms) <= 7000ms deadline.
      expect(finishedAt - t0).toBeLessThanOrEqual(7_000);
      expect(requested.some((u) => u.includes('/v1/finance/search'))).toBe(true);

      // Because stalled bodies timed out instead of succeeding empty, the next attempt retries and recovers.
      stallResponses = false;
      const recovered = await fetchChart('BODYHANG', '1d', '1y');
      expect(recovered?.ticker).toBe('BODYHANGIND.NS');
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it('bounds stalled getBySymbols preload and serves still-valid cached charts without DB access', async () => {
    await seed('PREHANG', 'NSE SME', { companyName: 'Preload Hang Ltd' });
    await seed('CACHEDQ', 'BSE, NSE', { companyName: 'Cached Quote Ltd' });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requested.push(url);
        const ticker = decodeURIComponent(url.split('/chart/')[1].split('?')[0]);
        if (ticker === 'PREHANG-SM.NS') {
          return new Response(
            JSON.stringify(chart(175, [170, 172, 175], ['2026-11-25', '2026-11-26', '2026-11-27'])),
            { status: 200 }
          );
        }
        if (ticker === 'CACHEDQ.NS') {
          return new Response(
            JSON.stringify(chart(220, [210, 215, 220], ['2026-11-25', '2026-11-26', '2026-11-27'])),
            { status: 200 }
          );
        }
        return new Response('{"chart":{"result":null}}', { status: 404 });
      })
    );

    const getBySymbolsSpy = vi
      .spyOn(IpoRepository, 'getBySymbols')
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            setTimeout(() => res([]), 10_000);
          })
      );

    try {
      const pending = getLiveQuotes(['PREHANG']);
      await vi.advanceTimersByTimeAsync(3_000);
      const quotes = await pending;
      // Preload timed out at 3000ms without poisoning tickerCache, falling back to per-symbol getBySymbol.
      expect(quotes.PREHANG?.ltp).toBe(175);
      expect(quotes.PREHANG?.ticker).toBe('PREHANG-SM.NS');

      // Drain the stalled preload timer, then warm a chart whose TTL outlasts the 30-minute tickerCache.
      await vi.advanceTimersByTimeAsync(7_500);
      await fetchChart('CACHEDQ', '1d', '5d', 60 * 60_000);
      await vi.advanceTimersByTimeAsync(31 * 60_000);

      getBySymbolsSpy.mockClear();
      const cachedQuotes = await getLiveQuotes(['CACHEDQ']);
      expect(cachedQuotes.CACHEDQ?.ltp).toBe(220);
      expect(getBySymbolsSpy).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});

describe('Logo lookups stay on public hosts (SSRF)', () => {
  it('accepts company domains and rejects IPs, localhost and internal names', async () => {
    const { isSafePublicHost } = await import('@/lib/security/publicHost');
    expect(isSafePublicHost('example.co.in')).toBe(true);
    expect(isSafePublicHost('www.tatamotors.com')).toBe(true);
    for (const bad of ['127.0.0.1', '169.254.169.254', '10.0.0.5', 'localhost', 'db.internal', 'printer.local', '[::1]', 'metadata', '']) {
      expect(isSafePublicHost(bad), bad).toBe(false);
    }
  });
});
