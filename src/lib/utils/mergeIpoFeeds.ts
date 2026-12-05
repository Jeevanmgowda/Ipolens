import type { LiveMarketIpoItem } from '@/types/liveMarket';
import { IpoDedupeIndex, isFalseOrDemoSymbol } from './ipoDeduplication';

function looksListed(item: LiveMarketIpoItem): boolean {
  return item.status === 'Listed' || Boolean(item.isListed) || (typeof item.currentPrice === 'number' && item.currentPrice > 0);
}

/**
 * Merges the IPO category feeds (upcoming, open, closed, listed, in that order) into one list with
 * each IPO once. The IPO radar and the DRHP analyst both build their lists with this, so their
 * tab counts agree. A listed copy of an IPO wins its status and quote fields.
 */
export function mergeIpoFeeds(items: LiveMarketIpoItem[]): LiveMarketIpoItem[] {
  const merged: LiveMarketIpoItem[] = [];
  const index = new IpoDedupeIndex();
  for (const item of items) {
    if (!item || !item.symbol || isFalseOrDemoSymbol(item.symbol)) continue;
    const at = index.findMatch(item.symbol, item.companyName);
    if (at === -1) {
      index.add(merged.length, item.symbol, item.companyName);
      merged.push(item);
      continue;
    }
    const existing = merged[at];
    if (looksListed(item)) {
      merged[at] = {
        ...existing,
        ...item,
        status: 'Listed',
        isListed: true,
        currentPrice: item.currentPrice ?? existing.currentPrice,
        previousClose: item.previousClose ?? existing.previousClose,
        dayChange: item.dayChange ?? existing.dayChange,
        dayChangePercent: item.dayChangePercent ?? existing.dayChangePercent,
        volume: item.volume ?? existing.volume,
      };
    } else if (looksListed(existing)) {
      merged[at] = {
        ...item,
        ...existing,
        status: 'Listed',
        isListed: true,
        currentPrice: existing.currentPrice,
        previousClose: existing.previousClose,
        dayChange: existing.dayChange,
        dayChangePercent: existing.dayChangePercent,
        volume: existing.volume,
      };
    } else {
      merged[at] = { ...existing, ...item };
    }
    index.add(at, merged[at].symbol, merged[at].companyName);
  }
  return merged;
}
