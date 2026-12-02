'use client';

/**
 * Small browser-side cache for the IPO card modals (Details, GMP, Chart).
 *
 * - `cachedJson` reuses a response (or a request still in flight) for a short time, so opening
 *   the same modal again, or switching back to a timeframe, does not hit the network.
 * - `prefetchForCard` starts the requests a card button will make as soon as the pointer is over
 *   it (or it gets focus), so by the time the click lands the data is usually already here.
 *
 * URL builders here are the single source of truth: the modal components use the same ones, so a
 * prefetch and the real request share one cache entry.
 */

type Entry = { at: number; ttl: number; promise: Promise<unknown> };
const cache = new Map<string, Entry>();
const MAX_ENTRIES = 300;

export function cachedJson<T = unknown>(
  url: string,
  ttlMs = 60_000,
  options?: { force?: boolean; skipCacheIf?: (json: T) => boolean }
): Promise<T> {
  const hit = !options?.force ? cache.get(url) : undefined;
  if (hit && Date.now() - hit.at < hit.ttl) {
    if (!options?.skipCacheIf) return hit.promise as Promise<T>;
    const skipCacheIf = options.skipCacheIf;
    return hit.promise.then((json) => {
      if (skipCacheIf(json as T)) {
        const stillOwned = cache.get(url)?.promise === hit.promise;
        if (stillOwned) cache.delete(url);
        return cachedJson<T>(url, ttlMs, { ...options, force: stillOwned });
      }
      return json as T;
    });
  }
  const deleteIfOwned = () => {
    if (cache.get(url)?.promise === promise) {
      cache.delete(url);
    }
  };
  const promise: Promise<unknown> = fetch(url)
    .then(async (res) => {
      const json = await res.json().catch(() => null);
      // Do not keep failures or caller-rejected empty payloads: the next attempt should retry.
      if (!res.ok || !json || json.success === false || options?.skipCacheIf?.(json as T)) {
        deleteIfOwned();
      }
      return json;
    })
    .catch((err) => {
      deleteIfOwned();
      throw err;
    });
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(url, { at: Date.now(), ttl: ttlMs, promise });
  return promise as Promise<T>;
}

export function prefetchJson<T = unknown>(
  url: string,
  ttlMs?: number,
  options?: { force?: boolean; skipCacheIf?: (json: T) => boolean }
): void {
  void cachedJson<T>(url, ttlMs, options).catch(() => {});
}

const enc = encodeURIComponent;
const isoDay = (d: Date) => d.toISOString().split('T')[0];

export const ipoDetailUrl = (symbol: string) => `/api/ipos/${enc(symbol)}`;
export const ipoSubscriptionUrl = (symbol: string) => `/api/ipos/${enc(symbol)}/subscription`;
export const gmpHistoryUrl = (symbol: string, tf: '1D' | '7D' | '1M' | 'All' = '7D') =>
  `/api/ipos/${enc(symbol)}/gmp/history?timeframe=${tf}`;
export const stockQuoteUrl = (symbol: string) => `/api/market/${enc(symbol)}/quote`;
export const stockOhlcUrl = (symbol: string, tf = '1m') => `/api/market/${enc(symbol)}/ohlc?timeframe=${tf}`;

/** Radar candle chart (NseLiveChart): same timeframes and date window as the component. */
export const RADAR_TIMEFRAMES = [
  { label: '1D (Intraday)', value: '1D', interval: '1minute' },
  { label: '1W', value: '1W', interval: '30minute' },
  { label: '1M', value: '1M', interval: 'day' },
  { label: '1Y', value: '1Y', interval: 'day' },
] as const;

export function radarCandlesUrl(instrumentKey: string, tfValue = '1D', now = new Date()): string {
  const tfObj = RADAR_TIMEFRAMES.find((t) => t.value === tfValue) || RADAR_TIMEFRAMES[0];
  const today = isoDay(now);
  const from = new Date(now);
  if (tfValue === '1W') from.setDate(from.getDate() - 7);
  else if (tfValue === '1M') from.setDate(from.getDate() - 30);
  else if (tfValue !== '1D') from.setFullYear(from.getFullYear() - 1);
  const fromDate = tfValue === '1D' ? today : isoDay(from);
  return `/api/ipos/charts?instrumentKey=${enc(instrumentKey)}&interval=${tfObj.interval}&from=${fromDate}&to=${today}`;
}

/** Cache lifetimes: prices move, issue details and GMP history much less. */
export const TTL = { details: 60_000, gmp: 60_000, quote: 20_000, candles: 30_000 } as const;

export type CardAction = 'details' | 'gmp' | 'chart';

/** Starts the requests the given card button will make. */
export function prefetchForCard(
  ipo: { symbol: string; status?: string; isListed?: boolean },
  action: CardAction,
  surface: 'radar' | 'live-market' = 'radar'
): void {
  const listed = ipo.isListed || ipo.status === 'Listed';
  if (action === 'details') {
    prefetchJson(ipoDetailUrl(ipo.symbol), TTL.details);
    prefetchJson(ipoSubscriptionUrl(ipo.symbol), TTL.details);
    return;
  }
  if (action === 'gmp' || (action === 'chart' && !listed)) {
    // Before listing, the Chart button shows the GMP trend.
    prefetchJson(gmpHistoryUrl(ipo.symbol, '7D'), TTL.gmp);
    return;
  }
  if (surface === 'radar') {
    prefetchJson<{ candles?: unknown[] }>(radarCandlesUrl(ipo.symbol, '1D'), TTL.candles, {
      skipCacheIf: (res) => !Array.isArray(res?.candles) || res.candles.length === 0,
    });
  } else {
    prefetchJson(stockQuoteUrl(ipo.symbol), TTL.quote);
    prefetchJson<{ data?: unknown[] }>(stockOhlcUrl(ipo.symbol, '1m'), TTL.candles, {
      skipCacheIf: (res) => !Array.isArray(res?.data) || res.data.length === 0,
    });
  }
}
