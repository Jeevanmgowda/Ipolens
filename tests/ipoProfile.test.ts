import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ingestIgDetail } from '@/lib/ingestion/ipo-ingestion.service';
import { IpoRepository } from '@/lib/repositories/ipo.repository';
import { getIpoProfile, profileIsStale } from '@/lib/services/ipo-profile.service';
import { createTestDatabase } from './helpers/testDb';
import fs from 'fs';
import path from 'path';
import { extractDetailPayload, parseDetailPayload } from '@/lib/ingestion/investorgain';
import { extractRscTextChunks, parseAnchorBook, parseFinancials, parseIssueObjects } from '@/lib/ingestion/investorgain-profile';

const fx = (f: string) => fs.readFileSync(path.join(__dirname, 'fixtures/ingestion', f), 'utf8');
const parse = (f: string) => {
  const html = fx(f);
  return parseDetailPayload(extractDetailPayload(html)!, extractRscTextChunks(html))!;
};

describe('InvestorGain offer profile (real captured pages, 7 Dec 2026)', () => {
  it('reads objects of the issue with amounts', () => {
    const d = parse('investorgain-detail-objects.html');
    expect(d.profile.objects).toEqual([
      { purpose: expect.stringMatching(/^Financing the capital expenditure/), amountCr: 32.92 },
      { purpose: expect.stringMatching(/^Pre-payment or scheduled re-payment/), amountCr: 40 },
      { purpose: 'General Corporate Purposes', amountCr: null },
    ]);
    expect(d.profile.anchorBook?.price).toBe(152);
    expect(d.profile.anchorBook?.totalShares).toBe(5550000);
  });

  it('reads lead managers, restated financials and the full anchor book', () => {
    const d = parse('investorgain-detail-ofs-anchors.html');
    // Pure offer for sale: no objects are listed, and none are invented.
    expect(d.profile.objects).toBeNull();
    expect(d.leadManagers).toEqual(expect.arrayContaining(['Kotak Mahindra Capital Co.Ltd.', 'JM Financial Ltd.', 'Axis Capital Ltd.']));

    const fy26 = d.profile.financials.find((p) => p.periodEnded === '31 Mar 2026')!;
    expect(fy26).toMatchObject({ totalIncomeCr: 1911.8, patCr: 436.7, ebitdaCr: 663.3, netWorthCr: 1953.6, totalBorrowingCr: 221.7 });
    expect(d.profile.financials.map((p) => p.periodEnded)).toEqual(['30 Sep 2026', '31 Mar 2026', '31 Mar 2025', '31 Mar 2024']);
    expect(d.profile.financials[0].netWorthCr).toBeNull();

    const book = d.profile.anchorBook!;
    expect(book.bidDate).toBe('2026-12-02');
    expect(book.price).toBe(657);
    expect(book.totalShares).toBe(12885843);
    expect(book.amountCr).toBeCloseTo(846.6, 1);
    expect(book.anchors[0]).toEqual({ name: 'SBI BALANCED HYBRID FUND', shares: 342474, amountCr: 22.5 });
    expect(book.anchors.length).toBeGreaterThan(10);
    expect(book.listComplete).toBe(true);
    const blurred = parseAnchorBook(
      `<p>A total of 1,000 shares at a price of Rs 100 per share will be allotted to the anchor investors.</p><table><tr><td>1</td><td>Fund A</td><td>500</td><td>0.01</td></tr><tr style="filter: blur(4px);"><td colspan="7"></td></tr></table>`
    )!;
    expect(blurred.listComplete).toBe(false);
    expect(blurred.anchors).toHaveLength(1);
    expect(d.profile.anchorBidDate).toBe('2026-12-02');
    expect(d.profile.sourceUrl).toBe('https://www.investorgain.com/ipo/encube-ethicals-ipo/2365/');
  });

  it('leaves the profile empty when the page has no RSC chunks', () => {
    const d = parseDetailPayload(extractDetailPayload(fx('investorgain-detail-open.html'))!)!;
    expect(d.profile.objects).toBeNull();
    expect(d.profile.financials).toEqual([]);
    expect(d.profile.anchorBook).toBeNull();
  });

  it('converts lakh financials to crore and handles empty input', () => {
    const html = `<table><thead><tr><th>Period Ended</th><th>31 Mar 2026</th></tr></thead><tbody>
      <tr><td>Total Income</td><td>1,250.00</td></tr><tr><td>Profit After Tax</td><td>150.50</td></tr></tbody>
      <tfoot><tr><td>Amount in ₹ Lakhs</td></tr></tfoot></table>`;
    expect(parseFinancials(html)).toEqual([
      expect.objectContaining({ periodEnded: '31 Mar 2026', totalIncomeCr: 12.5, patCr: 1.51 }),
    ]);
    expect(parseFinancials(null)).toEqual([]);
    expect(parseIssueObjects(null)).toEqual([]);
    expect(parseAnchorBook(null)).toBeNull();
  });
});

describe('Offer profile for every stored IPO', () => {
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ close } = await createTestDatabase());
  });
  afterEach(async () => close());

  it('stores the profile on ingestion and serves it without a source request', async () => {
    const detail = parse('investorgain-detail-ofs-anchors.html');
    await ingestIgDetail(detail);
    const rec = (await IpoRepository.getBySymbol('ENCUBE'))!;
    expect(rec.extra.profile?.anchorBook?.price).toBe(657);
    const fetchDetail = vi.fn();
    const res = await getIpoProfile(rec, { fetchDetail, now: Date.parse(rec.extra.profileFetchedAt!) + 60_000 });
    expect(fetchDetail).not.toHaveBeenCalled();
    expect(res.leadManagers).toHaveLength(3);
    expect(res.profile?.financials.length).toBe(4);
  });

  it('reads the source for an IPO stored before profiles were captured, and keeps it', async () => {
    const detail = parse('investorgain-detail-objects.html');
    await ingestIgDetail({ ...detail, leadManagers: [] });
    const id = (await IpoRepository.getBySymbol(detail.nseSymbol!))!.id;
    // Simulate a record from before this change: no profile in its extras.
    await IpoRepository.patchExtra(id, { profile: undefined, profileFetchedAt: undefined });
    const rec = (await IpoRepository.getById(id))!;
    expect(profileIsStale(rec)).toBe(true);

    const fetchDetail = vi.fn().mockResolvedValue(detail);
    const res = await getIpoProfile(rec, { fetchDetail });
    expect(fetchDetail).toHaveBeenCalledWith(detail.igId);
    expect(res.refreshed).toBe(true);
    expect(res.profile?.objects?.[0].amountCr).toBe(32.92);
    expect((await IpoRepository.getById(id))!.extra.profile?.objects).toHaveLength(3);
  });

  it('returns what is stored when the source fails', async () => {
    const detail = parse('investorgain-detail-objects.html');
    await ingestIgDetail(detail);
    const rec = (await IpoRepository.getBySymbol(detail.nseSymbol!))!;
    const res = await getIpoProfile(rec, { fetchDetail: vi.fn().mockRejectedValue(new Error('down')), now: Date.now() + 3600_000 });
    expect(res.refreshed).toBe(false);
    expect(res.profile?.objects).toHaveLength(3);
  });
});
