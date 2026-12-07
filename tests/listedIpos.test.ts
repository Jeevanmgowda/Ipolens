import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  fetchLiveListedIpos,
  fetchLiveIpoChart,
  LISTED_IPOS_REGISTRY,
} from '../src/services/listedIpoService';

// The service calls ipowatch.in and the exchange chart API. Unit tests must not depend on the network,
// so both are stubbed: the tracker page fails (the service falls back to its registry) and every
// chart request gets a small, well-formed exchange answer.
function stubExchange() {
  const day = 86_400;
  const start = 1_764_000_000;
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes('/v8/finance/chart/')) return new Response('unavailable', { status: 503 });
    const body = {
      chart: {
        result: [
          {
            meta: {
              regularMarketPrice: 250.5,
              chartPreviousClose: 245,
              regularMarketDayHigh: 252,
              regularMarketDayLow: 244,
              fiftyTwoWeekHigh: 300,
              fiftyTwoWeekLow: 180,
              regularMarketVolume: 120000,
              shortName: 'Stub Ltd',
            },
            timestamp: [start, start + day, start + 2 * day],
            indicators: { quote: [{ close: [240, 245, 250.5], volume: [1000, 2000, 3000] }] },
          },
        ],
      },
    };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('Listed IPO Live Service', () => {
  it('should return metadata registry of popular landmark listed IPOs', () => {
    expect(LISTED_IPOS_REGISTRY.length).toBeGreaterThanOrEqual(15);
    const bajaj = LISTED_IPOS_REGISTRY.find((i) => i.symbol === 'BAJAJHFL');
    expect(bajaj).toBeDefined();
    expect(bajaj?.issuePrice).toBe(70);
    expect(bajaj?.series).toBe('EQ');

    const krn = LISTED_IPOS_REGISTRY.find((i) => i.symbol === 'KRN');
    expect(krn).toBeDefined();
    expect(krn?.issuePrice).toBe(220);
  });

  it('should fetch live secondary market quotes with calculated gain metrics', async () => {
    stubExchange();
    const data = await fetchLiveListedIpos();
    expect(data.length).toBeGreaterThanOrEqual(15);

    for (const item of data) {
      expect(item.symbol).toBeTruthy();
      expect(item.companyName).toBeTruthy();
      expect(item.currentPrice).toBeGreaterThan(0);
      expect(item.issuePrice).toBeGreaterThan(0);
      expect(typeof item.totalGainPercent).toBe('number');
      expect(typeof item.dayChange).toBe('number');
      expect(typeof item.dayChangePercent).toBe('number');
      expect(item.fiftyTwoWeekHigh).toBeGreaterThanOrEqual(item.fiftyTwoWeekLow);
    }
  });

  it('should fetch live chart candle points for a listed IPO symbol', async () => {
    stubExchange();
    const chart = await fetchLiveIpoChart('BAJAJHFL', '1mo');
    expect(chart).toBeDefined();
    expect(chart?.symbol).toBe('BAJAJHFL');
    expect(chart?.range).toBe('1mo');
    expect(chart?.currentPrice).toBeGreaterThan(0);
    expect(chart?.points.length).toBeGreaterThan(0);

    const firstPoint = chart!.points[0];
    expect(firstPoint.timestamp).toBeGreaterThan(0);
    expect(firstPoint.price).toBeGreaterThan(0);
    expect(firstPoint.date).toBeTruthy();
  });
});
