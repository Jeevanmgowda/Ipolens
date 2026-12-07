import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { IpoRepository } from '@/lib/repositories/ipo.repository';
import { SupabaseIpoProvider, clearSupabaseIpoCache, ipoSymbolCandidates, toLiveIpoDetail } from '@/services/supabaseIpoProvider';
import { IpoService } from '@/services/ipoService';
import { findMarketMetadata } from '@/services/nseIpoService';
import { getCanonicalSymbol } from '@/lib/utils/ipoDeduplication';
import { createTestDatabase } from './helpers/testDb';

// Jio Platforms is stored by the InvestorGain feed as JPL. The app used to call it JIOPLAT and,
// when that symbol missed the database, showed a hard-coded placeholder (₹400–₹450, TBD dates,
// 0× subscription). Every JIOPLAT lookup must now land on the stored JPL row.
const JPL = {
  id: 'ig_2306',
  symbol: 'JPL',
  companyName: 'Jio Platforms Ltd.',
  series: 'EQ' as const,
  priceLow: 1065,
  priceHigh: 1119,
  lotSize: 12,
  issueSizeCr: 30187.65,
  freshIssueCr: 30187.65,
  ofsCr: 0,
  openDate: '2026-10-21',
  closeDate: '2026-10-23',
  allotmentDate: '2026-10-26',
  listingDate: '2026-10-28',
  registrar: 'Kfin Technologies Ltd.',
  registrarSlug: 'kfintech' as const,
  exchange: 'BSE, NSE',
  issuePrice: 1119,
  listingPrice: 1358,
  source: 'InvestorGain',
  extra: {},
};

describe('Jio Platforms symbol alias (JIOPLAT → stored JPL)', () => {
  it('canonicalises toward the stored symbol, not the old placeholder ticker', () => {
    expect(getCanonicalSymbol('JIOPLAT')).toBe('JPL');
    expect(getCanonicalSymbol('jioplat')).toBe('JPL');
    expect(getCanonicalSymbol('JPL')).toBe('JPL');
    expect(ipoSymbolCandidates('JIOPLAT')[0]).toBe('JPL');
    expect(ipoSymbolCandidates('JPL')[0]).toBe('JPL');
  });

  it('has no hard-coded placeholder record for Jio Platforms', () => {
    expect(findMarketMetadata('JIOPLAT')).toBeUndefined();
    expect(findMarketMetadata('JPL')).toBeUndefined();
    expect(findMarketMetadata('Jio Platforms Limited')).toBeUndefined();
  });

  describe('with the stored row', () => {
    let close: () => Promise<void>;
    beforeEach(async () => {
      ({ close } = await createTestDatabase());
      clearSupabaseIpoCache({ hard: true });
      await IpoRepository.upsert(JPL);
      await IpoRepository.recordSubscription(JPL.id, 'JPL', { retail: 6.1, nii: 18.4, qib: 45.2, employee: null, total: 21.36 });
      await IpoRepository.recordGmpPoints(JPL.id, 'JPL', 1119, [{ date: '2026-10-23', gmp: 246 }], 'InvestorGain');
    });
    afterEach(async () => close());

    it.each(['JIOPLAT', 'JPL'])('the detail pop-up for %s shows the listed JPL record', async (asked) => {
      const ipo = (await IpoService.getIpoDetails(asked))!;
      expect(ipo).not.toBeNull();
      expect(ipo.symbol).toBe('JPL');
      expect(ipo.status).toBe('Listed');

      const detail = toLiveIpoDetail(ipo);
      expect(detail.status).toBe('Listed');
      expect(detail.isListed).toBe(true);
      expect(detail.issueSizeCr).toBeCloseTo(30187.65, 2);
      expect(Number(detail.noOfTimesIssueSubscribed)).toBeCloseTo(21.36, 2);
      expect(detail.gmpEstimate).toBe(246);
      expect(detail.listingPrice).toBe(1358);
      expect(detail.lotSize).toBe(12);
      expect(detail.issuePrice).toContain('1119');
      expect(detail.issuePrice).not.toContain('450');
    });

    it('serves JIOPLAT from the shared list cache as well as the direct lookup', async () => {
      const provider = new SupabaseIpoProvider();
      await provider.getAllIpos(); // warm the shared cache
      expect((await provider.getIpoDetails('JIOPLAT'))?.symbol).toBe('JPL');
    });

    it('returns the JPL subscription for a JIOPLAT request', async () => {
      const sub = (await IpoService.getSubscription('JIOPLAT'))!;
      expect(sub.symbol).toBe('JPL');
      expect(sub.total).toBeCloseTo(21.36, 2);
    });
  });
});
