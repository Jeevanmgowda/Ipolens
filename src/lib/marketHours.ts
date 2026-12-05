import type { MarketStatus } from '@/types/liveMarket';

/**
 * NSE/BSE regular session: 09:15 to 15:30 IST, Monday to Friday. Pure and timezone-independent,
 * so the server and the browser agree (the browser uses it before the first response arrives).
 */
export function getNseMarketStatus(now: Date = new Date()): MarketStatus {
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const day = ist.getUTCDay();
  if (day === 0 || day === 6) return 'CLOSED';
  const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return minutes >= 9 * 60 + 15 && minutes <= 15 * 60 + 30 ? 'OPEN' : 'CLOSED';
}
