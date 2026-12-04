/** A last trade older than this means the scrip is not trading (suspended, migrated or delisted). */
export const STALE_TRADE_MS = 7 * 24 * 60 * 60 * 1000;

export function isStaleTrade(tradeTimeMs: number | undefined | null, now: number = Date.now()): boolean {
  return typeof tradeTimeMs === 'number' && Number.isFinite(tradeTimeMs) && now - tradeTimeMs > STALE_TRADE_MS;
}

/**
 * A quote whose last trade is stale did not move today: report no day change instead of
 * comparing an old price with an unrelated "previous close" (which produced +868% "today").
 */
export function withoutStaleDayChange<T extends { ltp: number; previousClose: number; change: number; changePercent: number }>(
  q: T,
  tradeTimeMs: number | undefined | null
): T {
  if (!isStaleTrade(tradeTimeMs)) return q;
  return { ...q, previousClose: q.ltp, change: 0, changePercent: 0 };
}
