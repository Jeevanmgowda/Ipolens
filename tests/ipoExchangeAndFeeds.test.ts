import { describe, expect, it } from 'vitest';
import { ipoExchangeLabel, ipoExchanges } from '@/lib/utils/ipoExchange';
import { mergeIpoFeeds } from '@/lib/utils/mergeIpoFeeds';
import type { LiveMarketIpoItem } from '@/types/liveMarket';

describe('ipoExchanges', () => {
  it('reads the stored exchange text', () => {
    expect(ipoExchanges('BSE, NSE')).toEqual(['NSE', 'BSE']);
    expect(ipoExchanges('NSE SME')).toEqual(['NSE']);
    expect(ipoExchanges('BSE SME')).toEqual(['BSE']);
    expect(ipoExchanges('NSE Emerge')).toEqual(['NSE']);
    expect(ipoExchanges(null)).toEqual([]);
  });

  it('labels both exchanges, one, or none', () => {
    expect(ipoExchangeLabel('NSE, BSE')).toBe('NSE & BSE');
    expect(ipoExchangeLabel('BSE SME')).toBe('BSE');
    expect(ipoExchangeLabel(undefined)).toBeNull();
  });
});

describe('mergeIpoFeeds', () => {
  const item = (over: Partial<LiveMarketIpoItem>): LiveMarketIpoItem =>
    ({
      id: 'x', symbol: 'ABC', companyName: 'ABC Ltd.', status: 'Closed', series: 'EQ', priceHigh: 100, priceLow: 95, lotSize: 10, ...over,
    } as LiveMarketIpoItem);

  it('keeps one row per IPO and lets the listed copy win', () => {
    const merged = mergeIpoFeeds([
      item({ status: 'Closed', exchange: 'BSE, NSE' }),
      item({ status: 'Listed', isListed: true, currentPrice: 120 }),
      item({ symbol: 'XYZ', companyName: 'XYZ Ltd.' }),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ status: 'Listed', isListed: true, currentPrice: 120, exchange: 'BSE, NSE' });
  });
});
