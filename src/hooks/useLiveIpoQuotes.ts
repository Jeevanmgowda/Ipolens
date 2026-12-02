'use client';

import { useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import type { LiveMarketIpoItem } from '@/types/liveMarket';

export interface LiveQuote {
  ltp: number;
  previousClose: number;
  change: number;
  changePercent: number;
  volume: number;
  timestamp: string;
}

export interface QuotedCacheEntry {
  at: number;
  quote: LiveQuote | null;
}

const MAX_LIVE_QUOTE_SYMBOLS = 50;
const QUOTE_FRESH_WINDOW_MS = 25_000;

export function quoteMatchesItem(item: LiveMarketIpoItem, q: LiveQuote): boolean {
  return (
    item.currentPrice === q.ltp &&
    item.previousClose === q.previousClose &&
    item.dayChange === q.change &&
    item.dayChangePercent === q.changePercent &&
    item.volume === q.volume &&
    item.quoteUpdatedAt === q.timestamp
  );
}

export function applyQuoteToItem(item: LiveMarketIpoItem, q: LiveQuote): LiveMarketIpoItem {
  return {
    ...item,
    currentPrice: q.ltp,
    previousClose: q.previousClose,
    dayChange: q.change,
    dayChangePercent: q.changePercent,
    volume: q.volume,
    quoteUpdatedAt: q.timestamp,
  };
}

export function selectSymbolsToFetch(
  symbols: string[],
  currentBySymbol: ReadonlyMap<string, LiveMarketIpoItem>,
  lastQuoted: ReadonlyMap<string, QuotedCacheEntry>,
  now: number,
  freshWindowMs = QUOTE_FRESH_WINDOW_MS
): string[] {
  return symbols.filter((s) => {
    const cached = lastQuoted.get(s);
    if (!cached || now - cached.at >= freshWindowMs || !cached.quote) return true;
    const current = currentBySymbol.get(s);
    return !current || !quoteMatchesItem(current, cached.quote);
  });
}

function nseOpenNow(): boolean {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return ist.getUTCDay() >= 1 && ist.getUTCDay() <= 5 && mins >= 555 && mins <= 930;
}

/**
 * Live feed for the IPO cards. Active issues get subscription, GMP and calendar from
 * /api/ipos/live-updates (every 60s while NSE is open, 5 min otherwise; the server re-reads stale
 * issues from InvestorGain). Listed issues get their price:
 * refreshes the price fields of listed IPO cards in place from /api/ipos/quotes (exchange price,
 * delayed up to ~15 min): every 30s while NSE is open, every 5 min otherwise. Watchlisted and
 * most recently listed IPOs first, bounded to a single 50-symbol batch so page loads stay fast.
 */
export function useLiveIpoQuotes(
  ipos: LiveMarketIpoItem[],
  setIpos: Dispatch<SetStateAction<LiveMarketIpoItem[]>>,
  watchlist: string[] = []
): void {
  const lastQuotedRef = useRef<Map<string, QuotedCacheEntry>>(new Map());
  const iposRef = useRef<LiveMarketIpoItem[]>(ipos);

  useEffect(() => {
    iposRef.current = ipos;
    if (!lastQuotedRef.current.size || !ipos.length) return;
    setIpos((prev) => {
      let changed = false;
      const next = prev.map((item) => {
        const cached = lastQuotedRef.current.get(item.symbol);
        if (!cached?.quote) return item;
        const q = cached.quote;
        if (item.quoteUpdatedAt && item.quoteUpdatedAt >= q.timestamp) return item;
        if (quoteMatchesItem(item, q)) return item;
        changed = true;
        return applyQuoteToItem(item, q);
      });
      return changed ? next : prev;
    });
  }, [ipos, setIpos]);

  const key = useMemo(() => {
    const listed = ipos
      .filter((i) => i.status === 'Listed' || i.isListed)
      .sort((a, b) => String(b.listingDate).localeCompare(String(a.listingDate)));
    const watchSet = new Set(watchlist.map((s) => s.toUpperCase()));
    const watched = listed.filter((i) => watchSet.has(i.symbol.toUpperCase()));
    const prioritized = [...new Set([...watched, ...listed].map((i) => i.symbol))];
    return prioritized.slice(0, Math.max(MAX_LIVE_QUOTE_SYMBOLS, watched.length)).join(',');
  }, [ipos, watchlist]);

  useEffect(() => {
    if (!key) return;
    const symbols = key.split(',').filter(Boolean);

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let activeController: AbortController | null = null;

    const runPoll = async (onlyMissing: boolean) => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      const now = Date.now();
      const currentBySymbol = new Map(iposRef.current.map((i) => [i.symbol, i]));
      const targetSymbols = onlyMissing
        ? selectSymbolsToFetch(symbols, currentBySymbol, lastQuotedRef.current, now)
        : symbols;
      if (!targetSymbols.length) return;

      const batches: string[][] = [];
      for (let idx = 0; idx < targetSymbols.length; idx += MAX_LIVE_QUOTE_SYMBOLS) {
        batches.push(targetSymbols.slice(idx, idx + MAX_LIVE_QUOTE_SYMBOLS));
      }

      activeController = new AbortController();
      const signal = activeController.signal;
      for (const batch of batches) {
        if (cancelled) break;
        try {
          const res = await fetch(`/api/ipos/quotes?symbols=${encodeURIComponent(batch.join(','))}`, { signal });
          const json = await res.json();
          if (!cancelled && json.success && json.quotes) {
            const stamped = Date.now();
            const quotes = json.quotes as Record<string, LiveQuote>;
            for (const s of batch) {
              lastQuotedRef.current.set(s, { at: stamped, quote: quotes[s] ?? null });
            }
            setIpos((prev) => {
              let changed = false;
              const next = prev.map((i) => {
                const q = quotes[i.symbol];
                if (!q || quoteMatchesItem(i, q)) return i;
                changed = true;
                return applyQuoteToItem(i, q);
              });
              return changed ? next : prev;
            });
          }
        } catch {
          // Keep the last prices; the next tick retries.
        }
      }
    };

    const scheduleNext = () => {
      if (cancelled) return;
      timer = setTimeout(async () => {
        await runPoll(false);
        scheduleNext();
      }, nseOpenNow() ? 30_000 : 5 * 60_000);
    };

    void runPoll(true).then(scheduleNext);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      activeController?.abort();
    };
  }, [key, setIpos]);

  // Active issues (open, opening soon, closed awaiting listing): subscription, GMP, dates.
  const activeKey = useMemo(
    () =>
      [...new Set(ipos.filter((i) => i.status !== 'Listed' && !i.isListed).map((i) => i.symbol))].join(','),
    [ipos]
  );

  useEffect(() => {
    if (!activeKey) return;
    const symbols = activeKey.split(',').filter(Boolean);
    const batches: string[][] = [];
    for (let idx = 0; idx < symbols.length; idx += 50) {
      batches.push(symbols.slice(idx, idx + 50));
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let activeController: AbortController | null = null;
    const tick = async (initial = false) => {
      if (cancelled) return;
      if (!initial && typeof document !== 'undefined' && document.hidden) {
        timer = setTimeout(() => void tick(false), nseOpenNow() ? 60_000 : 5 * 60_000);
        return;
      }
      activeController = new AbortController();
      for (const batch of batches) {
        if (cancelled) break;
        try {
          const res = await fetch(`/api/ipos/live-updates?symbols=${encodeURIComponent(batch.join(','))}`, {
            signal: activeController.signal,
          });
          const json = await res.json();
          if (!cancelled && json.success && json.updates) {
            const updates = json.updates as Record<string, Partial<LiveMarketIpoItem>>;
            const syncedAt = json.fetchedAt as string;
            setIpos((prev) => {
              let changed = false;
              const next = prev.map((i) => {
                const u = updates[i.symbol];
                if (!u) return i;
                changed = true;
                return { ...i, ...u, liveCheckedAt: syncedAt };
              });
              return changed ? next : prev;
            });
          }
        } catch {
          // Keep the last values; the next tick retries.
        }
      }
      if (!cancelled) timer = setTimeout(() => void tick(false), nseOpenNow() ? 60_000 : 5 * 60_000);
    };
    void tick(true);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      activeController?.abort();
    };
  }, [activeKey, setIpos]);
}
