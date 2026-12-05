import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestDatabase } from './helpers/testDb';
import { seedIpo } from './helpers/seed';
import { applyLivePrice, buildAnchorRecord, istToday, sortAnchorRecords, type AnchorSourceRow } from '@/services/anchorLockInService';

const TODAY = '2026-12-02';
const row = (over: Partial<AnchorSourceRow> = {}): AnchorSourceRow => ({
  symbol: 'ABC',
  companyName: 'ABC Ltd',
  series: 'EQ',
  status: 'Listed',
  listingDate: '2026-11-20',
  issuePrice: 100,
  issueSizeCr: 100,
  anchorLockin30: '2026-12-10',
  anchorLockin90: '2027-02-08',
  anchorShares: 4_000_000,
  ltp: 150,
  quoteAt: '2026-12-02T09:00:00.000Z',
  ...over,
});

describe('Anchor lock-in schedule (pure)', () => {
  it('splits anchor shares 50/50, values them at the live price and measures the anchors’ profit', () => {
    const r = buildAnchorRecord(row(), TODAY)!;
    expect(r.anchor30Day.sharesUnlocked).toBe(2_000_000);
    expect(r.anchor90Day.sharesUnlocked).toBe(2_000_000);
    expect(r.anchor30Day.daysRemaining).toBe(8);
    expect(r.anchor30Day.status).toBe('UPCOMING');
    expect(r.anchor30Day.valueCr).toBe(30); // 20 lakh shares x Rs150
    expect(r.totalAnchorValueCr).toBe(60);
    expect(r.anchorGainPct).toBe(50);
    expect(r.nextUnlockPctOfIssue).toBe(20); // Rs20 Cr at issue price of a Rs100 Cr issue
    expect(r.supplyRiskLevel).toBe('HIGH'); // near, large, anchors 50% in profit
    expect(r.supplyRiskNotice).toMatch(/50% in profit/);
  });

  it('rates lower risk when anchors are under water or the unlock is far away', () => {
    expect(buildAnchorRecord(row({ ltp: 90 }), TODAY)!.supplyRiskLevel).toBe('LOW');
    expect(buildAnchorRecord(row({ ltp: 90 }), TODAY)!.supplyRiskNotice).toMatch(/below their price/);
    expect(buildAnchorRecord(row({ ltp: 115, anchorShares: 1_000_000 }), TODAY)!.supplyRiskLevel).toBe('MEDIUM');
    expect(buildAnchorRecord(row({ anchorLockin30: '2027-01-20', anchorLockin90: '2027-03-20' }), TODAY)!.supplyRiskLevel).toBe('LOW');
  });

  it('marks expired tranches and fully released IPOs', () => {
    const half = buildAnchorRecord(row({ anchorLockin30: '2026-11-25' }), TODAY)!;
    expect(half.anchor30Day.status).toBe('EXPIRED');
    expect(half.anchor30Day.daysRemaining).toBe(0);
    expect(half.supplyRiskNotice).toMatch(/90-day tranche/);
    const done = buildAnchorRecord(row({ anchorLockin30: '2026-10-01', anchorLockin90: '2026-11-30' }), TODAY)!;
    expect(done.supplyRiskLevel).toBe('RELEASED');
    expect(buildAnchorRecord(row({ anchorLockin30: '2026-12-02' }), TODAY)!.anchor30Day.status).toBe('IMMINENT');
  });

  it('never invents numbers: unknown allocation, unlisted issue, bad dates', () => {
    const pending = buildAnchorRecord(row({ anchorShares: 0, status: 'Upcoming', ltp: null }), TODAY)!;
    expect(pending.totalAnchorShares).toBeNull();
    expect(pending.anchor30Day.valueCr).toBeNull();
    expect(pending.currentPrice).toBeNull();
    expect(pending.supplyRiskNotice).toMatch(/not been disclosed/);
    // A quote for a not-yet-listed symbol is ignored; the value uses the issue price.
    const unlisted = buildAnchorRecord(row({ status: 'Closed', ltp: 500 }), TODAY)!;
    expect(unlisted.currentPrice).toBeNull();
    expect(unlisted.anchor30Day.valueCr).toBe(20);
    expect(buildAnchorRecord(row({ anchorLockin30: 'soon' }), TODAY)).toBeNull();
    expect(buildAnchorRecord(row({ anchorLockin90: null }), TODAY)).toBeNull();
  });

  it('keeps the disclosed anchor book (shares x anchor price) apart from the market value', () => {
    // Rays of Belief: 20,92,190 anchor shares at Rs239, trading at Rs298.15.
    const r = buildAnchorRecord(row({ anchorShares: 2_092_190, issuePrice: 239, ltp: 298.15, issueSizeCr: 125 }), TODAY)!;
    expect(r.anchorBookCr).toBe(50); // what the anchors paid
    expect(r.totalAnchorValueCr).toBe(62.38); // worth today
    expect(r.valueBasis).toBe('MARKET');
    expect(r.valuePrice).toBe(298.15);
    expect(r.anchor30Day.valueCr).toBe(31.19);
    expect(r.anchor30Day.valueAtIssueCr).toBe(25);
    expect(r.supplyRiskNotice).toMatch(/at today's price/);
    const unlisted = buildAnchorRecord(row({ status: 'Closed', ltp: null }), TODAY)!;
    expect(unlisted.valueBasis).toBe('ISSUE');
    expect(unlisted.supplyRiskNotice).toMatch(/at the issue price/);
  });

  it('re-values a record with a newer live price and ignores older or unlisted ones', () => {
    const r = buildAnchorRecord(row(), TODAY)!; // Rs150 at 09:00Z
    const live = applyLivePrice(r, 200, '2026-12-02T09:30:00.000Z', TODAY);
    expect(live.currentPrice).toBe(200);
    expect(live.priceAsOf).toBe('2026-12-02T09:30:00.000Z');
    expect(live.anchorGainPct).toBe(100);
    expect(live.anchor30Day.valueCr).toBe(40);
    expect(live.anchorBookCr).toBe(r.anchorBookCr);
    expect(live.anchor90Day.expiryDate).toBe(r.anchor90Day.expiryDate);
    expect(applyLivePrice(r, 200, '2026-12-01T09:00:00.000Z', TODAY)).toBe(r);
    const upcoming = buildAnchorRecord(row({ status: 'Upcoming', ltp: null }), TODAY)!;
    expect(applyLivePrice(upcoming, 200, '2026-12-02T09:30:00.000Z', TODAY)).toBe(upcoming);
  });

  it('sorts the next unlock first and released IPOs last', () => {
    const a = buildAnchorRecord(row({ symbol: 'LATE', anchorLockin30: '2026-12-20' }), TODAY)!;
    const b = buildAnchorRecord(row({ symbol: 'SOON', anchorLockin30: '2026-12-04' }), TODAY)!;
    const c = buildAnchorRecord(row({ symbol: 'DONE', anchorLockin30: '2026-10-01', anchorLockin90: '2026-11-30' }), TODAY)!;
    expect(sortAnchorRecords([c, a, b]).map((r) => r.symbol)).toEqual(['SOON', 'LATE', 'DONE']);
  });

  it('uses the Indian calendar date', () => {
    expect(istToday(new Date('2026-12-01T19:00:00Z'))).toBe('2026-12-02'); // 00:30 IST
  });
});

describe('GET /api/ipos/anchor-lockin (PGlite)', () => {
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ close } = await createTestDatabase());
    const { clearAnchorLockInCache } = await import('@/lib/services/anchor-lockin.service');
    clearAnchorLockInCache();
  });
  afterEach(async () => close());

  const shift = (days: number) => new Date(Date.parse(`${istToday()}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const call = async (qs = '') => {
    const { GET } = await import('@/app/api/ipos/anchor-lockin/route');
    return GET(new Request(`http://localhost/api/ipos/anchor-lockin${qs}`));
  };

  it('returns real stored lock-ins with the latest quote, and no hardcoded records', async () => {
    const { getDb, schema } = await import('@/db');
    await seedIpo({
      id: 'ig_live', symbol: 'LIVEONE', openDate: shift(-20), closeDate: shift(-18), allotmentDate: shift(-17), listingDate: shift(-15),
      extra: { anchorLockin30: shift(5), anchorLockin90: shift(65), anchorShares: 1_000_000 },
    });
    await seedIpo({ id: 'ig_old', symbol: 'OLDONE', extra: { anchorLockin30: shift(-200), anchorLockin90: shift(-140), anchorShares: 10 } });
    await seedIpo({ id: 'ig_none', symbol: 'NOANCHOR', extra: {} });
    await getDb().insert(schema.marketQuotesTable).values({ symbol: 'LIVEONE', ltp: '130', open: '125', high: '131', low: '124', previousClose: '125' });

    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toMatch(/max-age/);
    const json = await res.json();
    expect(json.data.map((r: { symbol: string }) => r.symbol)).toEqual(['LIVEONE']);
    const r = json.data[0];
    expect(r.currentPrice).toBe(130);
    expect(r.anchorGainPct).toBe(30);
    expect(r.anchor30Day.daysRemaining).toBe(5);
    expect(r.anchor30Day.valueCr).toBe(6.5); // 5 lakh shares x Rs130
    expect(JSON.stringify(json)).not.toMatch(/SWIGGY|marqueeAnchors/);

    const one = await (await call('?symbol=liveone')).json();
    expect(one.count).toBe(1);
  });

  it('rejects malformed symbols without touching the database', async () => {
    for (const bad of ["?symbol=A'%20OR%201=1--", '?symbol=%3Cscript%3E', `?symbol=${'A'.repeat(40)}`]) {
      const res = await call(bad);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('Invalid symbol.');
    }
  });

  it('is public (no session needed) and read-only', async () => {
    const route = await import('@/app/api/ipos/anchor-lockin/route');
    expect(Object.keys(route).filter((k) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(k))).toEqual([]);
    expect((await call()).status).toBe(200);
  });

  it('retains newer cached quotes in AnchorLockInTracker and ignores older incoming timestamps', async () => {
    const { mergeLiveQuote } = await import('@/components/radar/AnchorLockInTracker');
    const cache = new Map<string, { ltp: number; at: string }>();

    mergeLiveQuote(cache, 'LIVEONE', { ltp: 180, timestamp: '2026-12-05T10:00:00.000Z' });
    expect(cache.get('LIVEONE')).toEqual({ ltp: 180, at: '2026-12-05T10:00:00.000Z' });

    // Older or equal timestamps must not overwrite the cached entry.
    mergeLiveQuote(cache, 'LIVEONE', { ltp: 150, timestamp: '2026-12-05T09:45:00.000Z' });
    expect(cache.get('LIVEONE')).toEqual({ ltp: 180, at: '2026-12-05T10:00:00.000Z' });
    mergeLiveQuote(cache, 'LIVEONE', { ltp: 160, timestamp: '2026-12-05T10:00:00.000Z' });
    expect(cache.get('LIVEONE')).toEqual({ ltp: 180, at: '2026-12-05T10:00:00.000Z' });

    // Newer timestamp replaces the cached entry.
    mergeLiveQuote(cache, 'LIVEONE', { ltp: 195, timestamp: '2026-12-05T10:05:00.000Z' });
    expect(cache.get('LIVEONE')).toEqual({ ltp: 195, at: '2026-12-05T10:05:00.000Z' });
  });
});
