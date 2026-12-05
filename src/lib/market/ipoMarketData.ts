import { isStaleTrade } from '@/lib/utils/quoteFreshness';
import { isDatabaseConfigured, getDb, schema } from '@/db';
import { IpoRepository, type IpoRecord } from '@/lib/repositories/ipo.repository';
import { fetchJson, UpstreamError } from '@/lib/ingestion/http';
import { yahooTickers } from '@/lib/ingestion/quotes';
import type { MarketOhlcCandle, MarketQuoteData } from '@/types/liveMarket';

/**
 * Real secondary-market data for any IPO stored in Supabase (and the main indices), from the
 * Yahoo Finance chart API (NSE/BSE, delayed up to ~15 min). The right ticker is derived from the
 * IPO's exchange: NSE Emerge issues trade as SYMBOL-SM.NS, BSE issues as CODE.BO / SYMBOL.BO.
 *
 * Nothing here invents a price: when no exchange data exists the functions return null / [].
 */

const SOURCE = 'Yahoo Finance';
const INDEX_TICKERS: Record<string, string> = {
  NIFTY: '^NSEI',
  'NIFTY 50': '^NSEI',
  NIFTY50: '^NSEI',
  SENSEX: '^BSESN',
  BANKNIFTY: '^NSEBANK',
};

interface YahooChartResult {
  meta?: {
    regularMarketPrice?: number;
    regularMarketDayHigh?: number;
    regularMarketDayLow?: number;
    regularMarketVolume?: number;
    regularMarketTime?: number;
    previousClose?: number;
    chartPreviousClose?: number;
    fiftyTwoWeekHigh?: number;
    fiftyTwoWeekLow?: number;
    currency?: string;
    shortName?: string;
    longName?: string;
  };
  timestamp?: number[];
  indicators?: {
    quote?: Array<{
      open?: Array<number | null>;
      high?: Array<number | null>;
      low?: Array<number | null>;
      close?: Array<number | null>;
      volume?: Array<number | null>;
    }>;
  };
}

export interface ChartFetch {
  ticker: string;
  result: YahooChartResult;
}

const tickerCache = new Map<string, { tickers: string[]; record: IpoRecord | null; expiry: number }>();
const chartCache = new Map<string, { data: ChartFetch | null; expiry: number }>();
const workingTicker = new Map<string, string>();

const SYMBOL_ALIASES: Record<string, string> = {
  JIOPLAT: 'JPL',
};

export function cleanSymbol(symbol: string): string {
  const cleaned = symbol.toUpperCase().replace(/\.(NS|BO)$/, '').replace(/^(NSE|BSE):/, '').trim();
  return SYMBOL_ALIASES[cleaned] || cleaned;
}

function buildTickerEntry(sym: string, record: IpoRecord | null) {
  const fromRecord = record ? yahooTickers(record) : [];
  const generic = /^[A-Z0-9&-]{1,20}$/.test(sym) ? [`${sym}.NS`, `${sym}.BO`] : [];
  const tickers = [...new Set([...(workingTicker.has(sym) ? [workingTicker.get(sym)!] : []), ...fromRecord, ...generic])];
  return { tickers, record, expiry: Date.now() + 30 * 60_000 };
}

const TICKER_PRELOAD_TIMEOUT_MS = 3000;

async function raceTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<{ timedOut: false; value: T } | { timedOut: true; value: null }> {
  if (timeoutMs <= 0) return { timedOut: true, value: null };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true; value: null }>((res) => {
        timer = setTimeout(() => res({ timedOut: true, value: null }), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function preloadTickerCache(symbols: string[]): Promise<void> {
  if (!isDatabaseConfigured()) return;
  const now = Date.now();
  const missing = [
    ...new Set(
      symbols
        .map(cleanSymbol)
        .filter(
          (sym) =>
            sym &&
            !INDEX_TICKERS[sym] &&
            !((tickerCache.get(sym)?.expiry ?? 0) > now) &&
            !((chartCache.get(`${sym}|1d|5d`)?.expiry ?? 0) > now)
        )
    ),
  ];
  if (!missing.length) return;
  const lookup = IpoRepository.getBySymbols(missing).catch(() => null);
  const outcome = await raceTimeout(lookup, TICKER_PRELOAD_TIMEOUT_MS);
  if (outcome.timedOut || !outcome.value) return;
  const bySymbol = new Map(outcome.value.map((r) => [r.symbol.toUpperCase(), r]));
  for (const sym of missing) {
    tickerCache.set(sym, buildTickerEntry(sym, bySymbol.get(sym) ?? null));
  }
}

async function resolve(symbol: string, timeoutMs?: number): Promise<{ tickers: string[]; record: IpoRecord | null; timedOut?: boolean }> {
  const sym = cleanSymbol(symbol);
  if (INDEX_TICKERS[sym]) return { tickers: [INDEX_TICKERS[sym]], record: null };
  const hit = tickerCache.get(sym);
  if (hit && Date.now() < hit.expiry) return hit;

  let record: IpoRecord | null = null;
  let timedOut = false;
  if (isDatabaseConfigured()) {
    if (timeoutMs !== undefined && timeoutMs <= 0) {
      timedOut = true;
    } else {
      const lookup = IpoRepository.getBySymbol(sym).catch(() => null);
      if (timeoutMs === undefined) {
        record = await lookup;
      } else {
        const result = await raceTimeout(lookup, timeoutMs);
        record = result.value;
        timedOut = result.timedOut;
      }
    }
  }
  const value = buildTickerEntry(sym, record);
  if (!timedOut) {
    tickerCache.set(sym, value);
  }
  return { tickers: value.tickers, record: value.record, timedOut };
}

function cleanCompanySearchQuery(name: string): string {
  return name
    .replace(/\b(limited|ltd\.?|private|pvt\.?|ipo)\b/gi, ' ')
    .replace(/\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function searchYahooIndiaTicker(
  companyName: string,
  timeoutMs = 3000
): Promise<{ tickers: string[]; failed: boolean }> {
  const query = cleanCompanySearchQuery(companyName);
  if (!query) return { tickers: [], failed: false };
  try {
    const json = await fetchJson<{
      quotes?: Array<{ symbol?: string; quoteType?: string; shortname?: string; longname?: string }>;
    }>(
      SOURCE,
      `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}`,
      { timeoutMs, retries: 0 }
    );
    const tokens = query
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 2);
    const tickers = (json.quotes || [])
      .filter((q) => {
        if (!q.symbol || !/\.(NS|BO)$/i.test(q.symbol)) return false;
        if (q.quoteType && q.quoteType !== 'EQUITY') return false;
        const candidateName = `${q.shortname || ''} ${q.longname || ''}`.toLowerCase().replace(/\./g, ' ');
        return tokens.length === 0 || tokens.some((t) => candidateName.includes(t));
      })
      .map((q) => q.symbol as string)
      .slice(0, 3);
    return { tickers, failed: false };
  } catch {
    return { tickers: [], failed: true };
  }
}

const FETCH_CHART_DEADLINE_MS = 7000;
const CHART_CANDIDATE_TIMEOUT_MS = 3000;

/** Fetches a Yahoo chart for the first ticker candidate that has data. Cached per range. */
export async function fetchChart(symbol: string, interval: string, range: string, ttlMs = 30_000): Promise<ChartFetch | null> {
  const sym = cleanSymbol(symbol);
  const key = `${sym}|${interval}|${range}`;
  const cached = chartCache.get(key);
  if (cached && Date.now() < cached.expiry) return cached.data;

  const deadline = Date.now() + FETCH_CHART_DEADLINE_MS;
  const { tickers, record, timedOut: resolveTimedOut } = await resolve(sym, Math.max(0, deadline - Date.now()));
  let found: ChartFetch | null = null;
  let hadTransportError = Boolean(resolveTimedOut);
  const tryTickers = async (candidates: string[]) => {
    for (const ticker of candidates) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        hadTransportError = true;
        break;
      }
      let json: { chart?: { result?: YahooChartResult[] } } | null = null;
      try {
        json = await fetchJson<{ chart?: { result?: YahooChartResult[] } }>(
          SOURCE,
          `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${interval}&range=${range}`,
          { timeoutMs: Math.min(CHART_CANDIDATE_TIMEOUT_MS, remainingMs), retries: 0 }
        );
      } catch (err) {
        if (!(err instanceof UpstreamError && err.status === 404)) {
          hadTransportError = true;
        }
      }
      const result = json?.chart?.result?.[0];
      if (result?.meta && typeof result.meta.regularMarketPrice === 'number') {
        workingTicker.set(sym, ticker);
        return { ticker, result };
      }
    }
    return null;
  };

  found = await tryTickers(tickers);
  let searchFailed = false;
  if (!found && record?.companyName) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      searchFailed = true;
    } else {
      const search = await searchYahooIndiaTicker(record.companyName, Math.min(CHART_CANDIDATE_TIMEOUT_MS, remainingMs));
      searchFailed = search.failed;
      const searched = search.tickers.filter((t) => !tickers.includes(t));
      if (searched.length > 0) {
        found = await tryTickers(searched);
      }
    }
  }

  // Remember genuine misses for longer so unknown symbols do not hammer the upstream,
  // but never negative-cache transient timeouts or upstream/search errors.
  if (found || (!hadTransportError && !searchFailed)) {
    chartCache.set(key, { data: found, expiry: Date.now() + (found ? ttlMs : 5 * 60_000) });
  }
  return found;
}

const round = (n: number) => Math.round(n * 100) / 100;

function series(result: YahooChartResult) {
  const q = result.indicators?.quote?.[0] ?? {};
  const ts = result.timestamp ?? [];
  const rows: Array<{ t: number; open: number; high: number; low: number; close: number; volume: number }> = [];
  ts.forEach((t, i) => {
    const close = q.close?.[i];
    const open = q.open?.[i];
    const high = q.high?.[i];
    const low = q.low?.[i];
    const volume = q.volume?.[i];
    if (
      typeof close !== 'number' || !Number.isFinite(close) ||
      typeof open !== 'number' || !Number.isFinite(open) ||
      typeof high !== 'number' || !Number.isFinite(high) ||
      typeof low !== 'number' || !Number.isFinite(low) ||
      typeof volume !== 'number' || !Number.isFinite(volume)
    ) {
      return;
    }
    rows.push({ t, open, high, low, close, volume });
  });
  return rows;
}

/** Latest quote; previous close is the prior daily close (not the start of the chart range). */
export async function getLiveQuote(symbol: string): Promise<(MarketQuoteData & { ticker: string; source: string }) | null> {
  const sym = cleanSymbol(symbol);
  const chart = await fetchChart(sym, '1d', '5d', 30_000);
  if (!chart) return null;
  const m = chart.result.meta!;
  const days = series(chart.result);
  const ltp = m.regularMarketPrice!;
  const prev =
    typeof m.previousClose === 'number'
      ? m.previousClose
      : days.length >= 2
        ? days[days.length - 2].close
        : typeof m.chartPreviousClose === 'number'
          ? m.chartPreviousClose
          : null;
  if (prev === null) return null;
  const today = days[days.length - 1];
  // Not traded for a week or more (suspended/migrated): no day change to report.
  const stale = isStaleTrade(m.regularMarketTime ? m.regularMarketTime * 1000 : null);
  const change = stale ? 0 : ltp - prev;
  const quote = {
    symbol: sym,
    ltp: round(ltp),
    open: round(today?.open ?? ltp),
    high: round(m.regularMarketDayHigh ?? today?.high ?? ltp),
    low: round(m.regularMarketDayLow ?? today?.low ?? ltp),
    previousClose: round(stale ? ltp : prev),
    volume: Math.max(0, Math.round(m.regularMarketVolume ?? today?.volume ?? 0)),
    change: round(change),
    changePercent: !stale && prev > 0 ? round((change / prev) * 100) : 0,
    timestamp: new Date((m.regularMarketTime ?? Date.now() / 1000) * 1000).toISOString(),
    isMock: false,
    ticker: chart.ticker,
    source: SOURCE,
  };
  void persistQuote(quote);
  return quote;
}

async function persistQuote(q: MarketQuoteData): Promise<void> {
  if (!isDatabaseConfigured() || q.symbol.startsWith('^')) return;
  try {
    const values = {
      symbol: q.symbol,
      ltp: q.ltp.toFixed(2),
      open: q.open.toFixed(2),
      high: q.high.toFixed(2),
      low: q.low.toFixed(2),
      previousClose: q.previousClose.toFixed(2),
      volume: Math.min(2_147_483_647, q.volume),
      change: q.change.toFixed(2),
      changePercent: q.changePercent.toFixed(2),
      timestamp: new Date(q.timestamp),
    };
    await getDb()
      .insert(schema.marketQuotesTable)
      .values(values)
      .onConflictDoUpdate({ target: schema.marketQuotesTable.symbol, set: values });
  } catch {
    // Best effort: the live value has already been returned to the caller.
  }
}

/** Many quotes at once (bounded concurrency), for refreshing cards. */
export async function getLiveQuotes(symbols: string[]): Promise<Record<string, MarketQuoteData & { ticker: string; source: string }>> {
  const unique = [...new Set(symbols.map(cleanSymbol))].slice(0, 60);
  await preloadTickerCache(unique);
  const out: Record<string, MarketQuoteData & { ticker: string; source: string }> = {};
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, unique.length) }, async () => {
      while (next < unique.length) {
        const s = unique[next++];
        const q = await getLiveQuote(s).catch(() => null);
        if (q) out[s] = q;
      }
    })
  );
  return out;
}

const TIMEFRAMES: Record<string, { interval: string; range: string }> = {
  '1m': { interval: '1m', range: '1d' },
  '5m': { interval: '5m', range: '5d' },
  '15m': { interval: '15m', range: '5d' },
  '30m': { interval: '30m', range: '1mo' },
  '1H': { interval: '60m', range: '1mo' },
  '1D': { interval: '1d', range: '1y' },
  '1W': { interval: '1wk', range: '2y' },
  '1M': { interval: '1mo', range: '5y' },
};

export async function getCandles(symbol: string, timeframe = '1D'): Promise<MarketOhlcCandle[]> {
  const tf = TIMEFRAMES[timeframe] ?? TIMEFRAMES['1D'];
  let chart = await fetchChart(symbol, tf.interval, tf.range, tf.interval.endsWith('m') ? 30_000 : 5 * 60_000);
  // A ticker can be reused: never show trading from before this IPO's listing day.
  const { record } = await resolve(symbol);
  const listedFrom = record?.listingDate
    ? new Date(`${record.listingDate}T00:00:00+05:30`).getTime() / 1000
    : null;
  const filterSinceListing = <T extends { t: number }>(items: T[]) =>
    listedFrom !== null && Number.isFinite(listedFrom)
      ? items.filter((r) => r.t >= listedFrom)
      : items;

  let rows = filterSinceListing(chart ? series(chart.result) : []);
  let intraday = /m$/.test(tf.interval);

  // Newly listed IPOs or weekend/holiday intraday queries may have < 2 bars; fall back to 15m/5d.
  if ((timeframe === '1D' || intraday) && rows.length < 2) {
    const intraChart = await fetchChart(symbol, '15m', '5d', 30_000);
    const intraRows = filterSinceListing(intraChart ? series(intraChart.result) : []);
    if (intraRows.length > rows.length) {
      chart = intraChart;
      rows = intraRows;
      intraday = true;
    }
  }

  if (!chart || !rows.length) return [];
  return rows.map((r) => {
    const d = new Date(r.t * 1000);
    return {
      time: intraday
        ? d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })
        : d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: '2-digit' }),
      timestamp: r.t * 1000,
      open: round(r.open),
      high: round(r.high),
      low: round(r.low),
      close: round(r.close),
      volume: r.volume,
    };
  });
}

export interface IpoChartPoint {
  timestamp: number;
  date: string;
  time: string;
  price: number;
  volume: number;
}

export interface IpoChartData {
  symbol: string;
  companyName: string;
  ticker: string;
  source: string;
  currentPrice: number;
  change: number;
  changePercent: number;
  previousClose: number;
  currency: string;
  range: string;
  dayHigh: number;
  dayLow: number;
  fiftyTwoWeekHigh: number | null;
  fiftyTwoWeekLow: number | null;
  issuePrice?: number;
  listingPrice?: number;
  listingDate?: string;
  gainVsIssuePct?: number;
  points: IpoChartPoint[];
}

const RANGE_INTERVAL: Record<string, string> = {
  '1d': '5m',
  '5d': '15m',
  '1mo': '1d',
  '3mo': '1d',
  '6mo': '1d',
  '1y': '1d',
  max: '1wk',
};

/** Price chart since listing for one IPO, with its issue and listing price from Supabase. */
export async function getIpoChart(symbol: string, rangeInput = '1mo'): Promise<IpoChartData | null> {
  const range = RANGE_INTERVAL[rangeInput.toLowerCase()] ? rangeInput.toLowerCase() : '1mo';
  const sym = cleanSymbol(symbol);
  const [first, quote, { record }] = await Promise.all([
    fetchChart(sym, RANGE_INTERVAL[range], range, range === '1d' || range === '5d' ? 30_000 : 5 * 60_000),
    getLiveQuote(sym),
    resolve(sym),
  ]);
  let chart = first;
  if (!chart || !quote) return null;
  let intraday = range === '1d' || range === '5d';
  // A newly listed stock has no history before its listing day; drop anything earlier.
  const listedFrom = record?.listingDate ? new Date(`${record.listingDate}T00:00:00+05:30`).getTime() / 1000 : 0;
  let rows = series(chart.result).filter((r) => r.t >= listedFrom);

  // Yahoo often has only one daily bar for NSE Emerge (SME) stocks and just-listed issues:
  // fall back to hourly bars for the month, then 15-minute bars for the week.
  if (!intraday && rows.length < 3) {
    for (const [interval, r] of [['60m', '1mo'], ['15m', '5d']] as const) {
      const alt = await fetchChart(sym, interval, r, 60_000);
      const altRows = alt ? series(alt.result).filter((x) => x.t >= listedFrom) : [];
      if (alt && altRows.length > rows.length) {
        chart = alt;
        rows = altRows;
        intraday = true;
        break;
      }
    }
  }
  const m = chart.result.meta!;
  const points = rows
    .map((r) => {
      const d = new Date(r.t * 1000);
      return {
        timestamp: r.t,
        date: intraday
          ? d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
          : d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', month: 'short', day: 'numeric' }),
        time: d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }),
        price: round(r.close),
        volume: r.volume,
      };
    });
  const issuePrice = record?.issuePrice ?? record?.priceHigh ?? undefined;
  return {
    symbol: sym,
    companyName: record?.companyName || m.longName || m.shortName || sym,
    ticker: chart.ticker,
    source: SOURCE,
    currentPrice: quote.ltp,
    change: quote.change,
    changePercent: quote.changePercent,
    previousClose: quote.previousClose,
    currency: m.currency || 'INR',
    range,
    dayHigh: quote.high,
    dayLow: quote.low,
    fiftyTwoWeekHigh: typeof m.fiftyTwoWeekHigh === 'number' ? round(m.fiftyTwoWeekHigh) : null,
    fiftyTwoWeekLow: typeof m.fiftyTwoWeekLow === 'number' ? round(m.fiftyTwoWeekLow) : null,
    issuePrice: issuePrice ?? undefined,
    listingPrice: record?.listingPrice ?? undefined,
    listingDate: record?.listingDate ?? undefined,
    gainVsIssuePct: issuePrice ? round(((quote.ltp - issuePrice) / issuePrice) * 100) : undefined,
    points,
  };
}

/** Test seam. */
export function clearMarketDataCaches(): void {
  tickerCache.clear();
  chartCache.clear();
  workingTicker.clear();
}
