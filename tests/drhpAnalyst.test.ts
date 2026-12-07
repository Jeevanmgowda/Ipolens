import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { tagSections, chunkPages, detectSectionStart } from '@/lib/services/drhp/document-parsing';
import { scoreOffer, scoreFinancials, scoreValuation, scoreOverview, buildScorecard, median, chronologicalFullYears, latestFullYear, verifyAdjustedPat, mentionsAmountCr, usablePeerPes } from '@/lib/services/drhp/scoring';
import type { Financials, OfferStructure, Overview, Valuation } from '@/lib/services/drhp/schemas';
import { createTestDatabase } from './helpers/testDb';
import { seedIpo, seedUser } from './helpers/seed';

// Gemini is mocked: deterministic embeddings and canned *extractions* (the LLM's job), so the test
// exercises retrieval, persistence and the deterministic scoring end to end without network calls.
vi.mock('@/lib/services/drhp/gemini', () => {
  const vec = (text: string) => {
    const v = new Array(768).fill(0);
    for (const w of text.toLowerCase().split(/\W+/)) if (w) v[(w.charCodeAt(0) * 31 + w.length) % 768] += 1;
    const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / n);
  };
  return {
    EMBEDDING_DIMENSIONS: 768,
    embedTexts: vi.fn(async (texts: string[]) => texts.map(vec)),
    generateJson: vi.fn(async ({ prompt }: { prompt: string }) => {
      if (prompt.startsWith('Extract the offer structure')) {
        return { freshIssueCr: 300, ofsCr: 700, totalIssueCr: 1000, freshIssueShares: null, ofsShares: null, sellingShareholders: [{ name: 'Promoter A', type: 'promoter', detail: '1 cr shares' }], objectsOfIssue: [{ purpose: 'Repayment of borrowings', amountCr: 200 }], notes: 'Mostly OFS', citations: [3] };
      }
      if (prompt.startsWith('Extract restated financial')) {
        return { unit: 'INR crore', periods: [
          { label: 'FY2024', isFullYear: true, revenueCr: 500, ebitdaCr: 80, patCr: 40, cfoCr: 45, totalDebtCr: 100, netWorthCr: 300, ronwPct: 13, epsBasic: 4 },
          { label: 'FY2025', isFullYear: true, revenueCr: 600, ebitdaCr: 100, patCr: 55, cfoCr: 50, totalDebtCr: 90, netWorthCr: 350, ronwPct: 15.7, epsBasic: 5 },
          { label: 'FY2026', isFullYear: true, revenueCr: 750, ebitdaCr: 130, patCr: 75, cfoCr: 70, totalDebtCr: 80, netWorthCr: 420, ronwPct: 17.8, epsBasic: 5 },
        ], notes: '', citations: [5, 6] };
      }
      if (prompt.startsWith('From the "Basis for Offer Price"')) {
        return { epsForPe: 5, issuePeAtUpperBand: null, peers: [{ name: 'Peer 1', marketPrice: null, eps: null, peRatio: 25, ronwPct: 14, revenueCr: 900 }, { name: 'Peer 2', marketPrice: null, eps: null, peRatio: 15, ronwPct: 12, revenueCr: 700 }], notes: '', citations: [7] };
      }
      if (prompt.startsWith('Summarise the business')) {
        return { businessSummary: 'Makes widgets.', risks: [{ title: 'Customer concentration', detail: 'Top 5 = 60%', severity: 'high', page: 2 }], growthDrivers: [{ title: 'Exports', detail: 'x', page: 4 }, { title: 'Capacity', detail: 'y', page: 4 }], litigation: { material: false, summary: 'None material', page: null }, customerConcentration: { level: 'high', summary: 'Top 5 = 60%', page: 2 }, citations: [2, 4] };
      }
      if (prompt.startsWith('QUESTION:')) return { found: true, answer: 'Proceeds repay debt (p. 3).', pages: [3] };
      return { summary: 'Fair business, majority OFS, priced at a premium.', pros: [{ point: 'Growing profits', page: 6 }], cons: [{ point: 'Mostly OFS', page: 3 }] };
    }),
  };
});

const filler = (topic: string) => `${topic} `.repeat(120);
const PAGES = [
  'DRAFT RED HERRING PROSPECTUS\nTest IPO Limited\n' + filler('cover summary'),
  'RISK FACTORS\n' + filler('risk customer concentration top five customers revenue'),
  'THE OFFER\n' + filler('fresh issue offer for sale selling shareholders promoter aggregating crore'),
  'OUR BUSINESS\n' + filler('our strengths exports capacity growth'),
  'RESTATED FINANCIAL INFORMATION\n' + filler('revenue from operations profit after tax'),
  filler('net cash generated from operating activities borrowings net worth'),
  'BASIS FOR OFFER PRICE\n' + filler('price earnings ratio comparison with listed industry peers EPS'),
];

describe('DRHP parsing', () => {
  it('detects chapter headings but ignores a table of contents page', () => {
    expect(detectSectionStart('RISK FACTORS\nSome text')).toBe('risk_factors');
    expect(detectSectionStart('TABLE OF CONTENTS\nRISK FACTORS\nTHE OFFER\nCAPITAL STRUCTURE\nOBJECTS OF THE OFFER\n')).toBeNull();
  });

  it('carries sections across pages and chunks within sections with real page numbers', () => {
    const tagged = tagSections(PAGES);
    expect(tagged[5].section).toBe('financial_statements'); // continuation page
    const chunks = chunkPages(tagged, 150, 30);
    expect(chunks.length).toBeGreaterThan(PAGES.length);
    for (const c of chunks) {
      expect(c.pageEnd).toBeGreaterThanOrEqual(c.pageStart);
      expect(tagged[c.pageStart - 1].section).toBe(c.section);
    }
  });
});

describe('Deterministic 4-factor scoring', () => {
  const offer = (fresh: number, ofs: number): OfferStructure => ({ freshIssueCr: fresh, ofsCr: ofs, totalIssueCr: fresh + ofs, freshIssueShares: null, ofsShares: null, sellingShareholders: [], objectsOfIssue: [], notes: '', citations: [] });

  it('penalises a majority offer for sale', () => {
    expect(scoreOffer(offer(1000, 0)).score).toBe(2.5);
    expect(scoreOffer(offer(300, 700)).score).toBe(1);
    expect(scoreOffer(offer(100, 900)).score).toBe(0.5);
  });

  it('flags growth without profit', () => {
    const f: Financials = { unit: 'INR crore', notes: '', citations: [], periods: [
      { label: 'FY24', isFullYear: true, revenueCr: 100, ebitdaCr: -20, patCr: -30, adjustedPatCr: null, exceptionalItemsCr: null, cfoCr: -25, totalDebtCr: 10, netWorthCr: 50, ronwPct: null, epsBasic: -2 },
      { label: 'FY25', isFullYear: true, revenueCr: 200, ebitdaCr: -10, patCr: -20, adjustedPatCr: null, exceptionalItemsCr: null, cfoCr: -15, totalDebtCr: 10, netWorthCr: 40, ronwPct: null, epsBasic: -1 },
    ] };
    const s = scoreFinancials(f);
    expect(s.score).toBeLessThan(1.5);
    expect(s.reasons.join(' ')).toMatch(/not yet profitable/);
  });

  it('scores profit and P/E without a one-off exceptional gain (Integris FY2026)', () => {
    // RHP p. 24: FY2026 restated profit ₹2,916.48M includes a ₹1,695.01M exceptional gain on a
    // deemed disposal of investments; excluding it, profit is ₹1,221.47M (p. 27 "Adjusted profit" row).
    const y = (label: string, revenueCr: number, patCr: number, adjustedPatCr: number | null, cfoCr: number) =>
      ({ label, isFullYear: true, revenueCr, ebitdaCr: null, patCr, adjustedPatCr, exceptionalItemsCr: null, cfoCr, totalDebtCr: null, netWorthCr: null, ronwPct: null, epsBasic: null });
    const f: Financials = { unit: 'INR crore', notes: '', citations: [], periods: [
      y('FY2024', 1553.38, -4.88, 21.46, 97.26), y('FY2025', 1902.47, 70.68, 103.35, 155.54), y('FY2026', 2578.6, 291.65, 122.15, 232.45),
    ] };
    const s = scoreFinancials(f);
    expect(s.metrics.latestCorePatCr).toBe(122.15);
    expect(s.reasons.join(' ')).toMatch(/includes a one-off gain of ₹169.5 Cr; underlying PAT is ₹122.15 Cr/);

    const v = { epsForPe: 27.2, issuePeAtUpperBand: null, peers: [{ name: 'A', marketPrice: null, eps: null, peRatio: 36, ronwPct: null, revenueCr: null }, { name: 'B', marketPrice: null, eps: null, peRatio: 44, ronwPct: null, revenueCr: null }], notes: '', citations: [] };
    const reported = scoreValuation(v, 473, null);
    const underlying = scoreValuation(v, 473, null, latestFullYear(f));
    expect(reported.metrics.issuePe).toBeCloseTo(17.4, 1);
    // 17.4x on reported EPS is ~41.5x on underlying profit: above the peer median, not below it.
    expect(underlying.metrics.issuePe).toBeCloseTo(41.5, 0);
    expect(underlying.score).toBeLessThan(reported.score);
    expect(underlying.reasons.join(' ')).toMatch(/on underlying profit it is 41/);
  });

  describe('P/E checks (real misreads)', () => {
    const peer = (name: string, peRatio: number | null, marketPrice: number | null = null, eps: number | null = null) =>
      ({ name, marketPrice, eps, peRatio, ronwPct: null, revenueCr: null });
    const val = (peers: Valuation['peers'], issuePeAtUpperBand: number | null = null, epsForPe: number | null = null): Valuation =>
      ({ epsForPe, issuePeAtUpperBand, peers, notes: '', citations: [] });

    it('uses price / EPS when the P/E was read from the EPS column (Shreyas Fabtech RHP p. 107)', () => {
      // "Sambhv Steel Tubes Limited 123.53 2.41 51.26": price, EPS, P/E.
      const { pes, notes } = usablePeerPes([peer('Sambhv Steel Tubes Limited', 2.41, 123.53, 2.41)]);
      expect(pes[0]).toBeCloseTo(51.26, 1);
      expect(notes[0]).toMatch(/P\/E taken as 51.3x/);
      const s = scoreValuation(val([peer('Sambhv Steel Tubes Limited', 2.41, 123.53, 2.41)], null, 3.65), 70, null);
      expect(s.metrics.peerMedianPe).toBeCloseTo(51.3, 1);
      expect(s.metrics.issuePe).toBeCloseTo(19.2, 1); // was scored as +696% vs a 2.4x "peer"
      expect(s.score).toBe(2.5);
    });

    it('leaves a near-zero-earnings peer out of the median (ESDS vs E2E Networks at 819.78x)', () => {
      const s = scoreValuation(val([peer('E2E Networks Limited', 819.78)], null, 12.03), 429, null);
      expect(s.metrics.peerMedianPe).toBeNull();
      expect(s.reasons.join(' ')).toMatch(/E2E Networks Limited's P\/E of 819.8x is left out/);
      expect(s.score).toBe(1); // no usable peer: not "96% cheaper than peers"
    });

    it('does not score an implausible issue P/E (Yogiraj Powertech: 1.31x is the pre-bonus column)', () => {
      const s = scoreValuation(val([peer('Parth Electricals', 28.92), peer('Lakshya Powertech', 4.68)], 1.31, 57.08), null, null);
      expect(s.metrics.issuePe).toBeNull();
      expect(s.score).toBe(0.5);
      expect(s.reasons.join(' ')).toMatch(/1.3x\) is implausible/);
    });
  });

  it('keeps an adjusted PAT only when the document backs it', () => {
    // Integris RHP: the statement and the KPI comparison table (company first, then peers).
    const context =
      'Restated profit before exceptional items and tax 618.56 417.82 1,841.12 Exceptional items 12.72 (2,362.18) (1,695.01) ' +
      'Restated profit/(loss) for the period/year 438.98 2,675.67 2,916.48 Adjusted profit for the period/year 451.70 313.49 1,221.47 ' +
      'Adjusted PAT (₹ In Million) 1,221.47 1,243.30 3,275.34 346.96';
    const period = (adjustedPatCr: number | null, exceptionalItemsCr: number | null) => ({
      label: 'FY2026', isFullYear: true, revenueCr: 2578.6, ebitdaCr: null, patCr: 291.648, adjustedPatCr, exceptionalItemsCr,
      cfoCr: null, totalDebtCr: null, netWorthCr: null, ronwPct: null, epsBasic: null,
    });
    const f = (adj: number | null, ex: number | null): Financials => ({ unit: 'INR crore', notes: '', citations: [], periods: [period(adj, ex)] });

    // The company's own figure, matching its exceptional gain: kept.
    expect(verifyAdjustedPat(f(122.147, 169.501), context).periods[0].adjustedPatCr).toBe(122.147);
    // A peer's figure from the comparison table (₹3,275.34M): it is in the text, but does not
    // reconcile with the exceptional items, so reported profit is used.
    expect(verifyAdjustedPat(f(327.534, 169.501), context).periods[0].adjustedPatCr).toBeNull();
    // Figures that are not in the document, or no exceptional items: dropped.
    expect(verifyAdjustedPat(f(130, 161.6), context).periods[0].adjustedPatCr).toBeNull();
    expect(verifyAdjustedPat(f(122.147, null), context).periods[0].adjustedPatCr).toBeNull();
    expect(mentionsAmountCr('profit of ₹1,221.47 million', 122.147)).toBe(true);
  });

  it('treats a profit that exists only because of a one-off gain as a loss', () => {
    const y = (label: string, patCr: number, adjustedPatCr: number | null) =>
      ({ label, isFullYear: true, revenueCr: 100, ebitdaCr: null, patCr, adjustedPatCr, exceptionalItemsCr: null, cfoCr: null, totalDebtCr: null, netWorthCr: null, ronwPct: null, epsBasic: null });
    const f: Financials = { unit: 'INR crore', notes: '', citations: [], periods: [y('FY2025', -5, null), y('FY2026', 10, -20)] };
    expect(scoreFinancials(f).reasons.join(' ')).toMatch(/Loss-making before exceptional items/);
    const v = scoreValuation({ epsForPe: 2, issuePeAtUpperBand: null, peers: [], notes: '', citations: [] }, 100, null, latestFullYear(f));
    expect(v.metrics.issuePe).toBeNull();
    expect(v.reasons[0]).toMatch(/only because of a one-off gain/);
  });

  it('orders years oldest-first even when the model lists them newest-first', () => {
    const p = (label: string, revenueCr: number, patCr: number, isFullYear = true) => ({ label, isFullYear, revenueCr, ebitdaCr: null, patCr, adjustedPatCr: null, exceptionalItemsCr: null, cfoCr: null, totalDebtCr: null, netWorthCr: null, ronwPct: null, epsBasic: null });
    const f: Financials = { unit: 'INR crore', notes: '', citations: [], periods: [
      p('FY2026', 223, 7.9), p('FY2025', 193, 5.1), p('FY2024', 210, 3.8), p('30 Jun 2026 (Stub)', 79, 3.5, false),
    ] };
    expect(chronologicalFullYears(f.periods).map((x) => x.label)).toEqual(['FY2024', 'FY2025', 'FY2026']);
    const s = scoreFinancials(f);
    expect(s.metrics.latestPatCr).toBe(7.9);
    expect(s.reasons.join(' ')).toMatch(/Profitable in FY2026/);
    expect(s.reasons.join(' ')).toMatch(/PAT improved/);
    expect(Number(s.metrics.revenueCagrPct)).toBeGreaterThan(0);
    // Missing cash flow is reported as not found, not as weak cash conversion.
    expect(s.reasons.join(' ')).toMatch(/not found/);
    expect(s.reasons.join(' ')).not.toMatch(/Cash conversion is weak/);

    const labels = (ls: string[]) => chronologicalFullYears(ls.map((l) => p(l, 1, 1))).map((x) => x.label);
    expect(labels(['FY 2025-26', 'FY 2023-24', 'FY 2024-25'])).toEqual(['FY 2023-24', 'FY 2024-25', 'FY 2025-26']);
    expect(labels(['March 31, 2025', 'March 31, 2024'])).toEqual(['March 31, 2024', 'March 31, 2025']);
    expect(labels(["FY'25", "FY'24"])).toEqual(["FY'24", "FY'25"]);
    expect(labels(['Year A', 'FY2024'])).toEqual(['Year A', 'FY2024']); // unknown label: keep the given order
  });

  it('scores valuation against the peer median', () => {
    const v = (peers: number[]): Valuation => ({ epsForPe: 5, issuePeAtUpperBand: null, peers: peers.map((p, i) => ({ name: `P${i}`, marketPrice: null, eps: null, peRatio: p, ronwPct: null, revenueCr: null })), notes: '', citations: [] });
    expect(median([10, 30, 20])).toBe(20);
    expect(scoreValuation(v([30, 40]), 100, null).score).toBe(2.5); // 20x vs 35x
    expect(scoreValuation(v([10]), 100, null).score).toBe(0.25); // 20x vs 10x
    expect(scoreValuation(v([]), 100, null).score).toBe(1); // no peers disclosed
    expect(scoreValuation({ ...v([20]), epsForPe: -1 }, 100, null).score).toBe(0.5); // loss-making
  });

  it('builds a rating out of 10 with a verdict', () => {
    const overview: Overview = { issuerName: null, businessSummary: '', risks: [], growthDrivers: [], litigation: { material: false, summary: '', page: null }, customerConcentration: { level: 'low', summary: '', page: null }, citations: [] };
    const card = buildScorecard([scoreOffer(offer(1000, 0)), { ...scoreOverview(overview) }, scoreOverview(overview), scoreOverview(overview)]);
    expect(card.total).toBeLessThanOrEqual(10);
    expect(card.verdict).toBe('APPLY');
  });
});

describe('DRHP analyst end to end (PGlite + pgvector, Gemini mocked)', () => {
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ close } = await createTestDatabase());
  });
  afterEach(async () => close());

  it('indexes pages, retrieves with hybrid search, scores and answers with citations', async () => {
    const { id: userId } = await seedUser();
    await seedIpo();
    const { getDb, schema } = await import('@/db');
    const { indexDocument } = await import('@/lib/services/drhp/document.service');
    const { analyzeDocument, askDocument } = await import('@/lib/services/drhp/analyst.service');

    await getDb().insert(schema.drhpDocumentsTable).values({ id: 'doc1', userId, symbol: 'TESTIPO', sha256: 'x'.repeat(64), pageCount: PAGES.length });
    await getDb().insert(schema.drhpPagesTable).values(PAGES.map((text, i) => ({ documentId: 'doc1', pageNumber: i + 1, text })));

    const { chunks } = await indexDocument('doc1');
    expect(chunks).toBeGreaterThan(0);

    const result = await analyzeDocument('doc1');
    const byKey = Object.fromEntries(result.scorecard.factors.map((f) => [f.key, f]));
    expect(byKey.offer.metrics.ofsSharePct).toBe(70);
    expect(byKey.valuation.metrics.issuePe).toBe(20); // price 100 / EPS 5
    expect(byKey.valuation.metrics.peerMedianPe).toBe(20);
    expect(result.scorecard.total).toBeGreaterThan(0);
    expect(result.scorecard.total).toBeLessThanOrEqual(10);
    expect(result.disclaimer).toMatch(/not investment advice/);

    const answer = await askDocument('doc1', 'How will the proceeds be used?');
    expect(answer.found).toBe(true);
    expect(answer.sources.length).toBeGreaterThan(0);
  });
});
