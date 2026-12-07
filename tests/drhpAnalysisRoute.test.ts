import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestDatabase } from './helpers/testDb';
import { seedIpo } from './helpers/seed';

// The real analysis downloads a PDF and calls Gemini; here we only check the click flow.
const started = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/services/drhp/pipeline', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/services/drhp/pipeline')>();
  return {
    ...real,
    analyseIpo: vi.fn(async (symbol: string) => {
      started.push(symbol);
      return real.getIpoDrhpStatus(symbol);
    }),
  };
});

import { POST } from '@/app/api/analysis/route';
import { createSession } from '@/lib/security/session';

const req = (body: unknown, cookie?: string) =>
  new Request('http://localhost/api/analysis', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });

describe('DRHP Analyst: clicking an IPO', () => {
  let close: () => Promise<void>;
  let cookie: string;
  beforeEach(async () => {
    started.length = 0;
    ({ close } = await createTestDatabase());
    cookie = `ipolens_session=${(await createSession('usr_ret_02', false)).token}`;
  });
  afterEach(async () => close());

  it('starts the RHP analysis and reports progress instead of an error', async () => {
    await seedIpo({ symbol: 'RHPCO', extra: { rhpUrl: 'https://www.bseindia.com/rhp.pdf' } });
    const res = await POST(req({ symbol: 'RHPCO' }, cookie));
    expect(res.status).toBe(202);
    const json = await res.json();
    expect(json.state).toBe('PROCESSING');
    expect(json.stage).toBe('downloading');
    expect(json.documentKind).toBe('RHP');
    await new Promise((r) => setTimeout(r, 0));
    expect(started).toEqual(['RHPCO']);
  });

  it('returns the 4-checkpoint result once the analysis is ready', async () => {
    await seedIpo({ symbol: 'DONECO', extra: { rhpUrl: 'https://www.bseindia.com/d.pdf' } });
    const { getDb, schema } = await import('@/db');
    await getDb().insert(schema.drhpDocumentsTable).values({
      id: 'doc_done', userId: 'system', symbol: 'DONECO', sourceUrl: 'https://www.bseindia.com/d.pdf', fileName: 'RHP', sha256: 'd'.repeat(64), pageCount: 300, status: 'READY',
    });
    const result = {
      documentId: 'doc_done', symbol: 'DONECO', companyName: 'Done Co', generatedAt: '2026-12-01T00:00:00Z', model: 'm',
      scorecard: { total: 7, verdict: 'APPLY', verdictLabel: 'Apply', factors: [{ key: 'offer', label: 'OFS vs fresh issue', score: 2, max: 2.5, reasons: ['30% OFS'], metrics: {} }] },
      offer: { freshIssueCr: 70, ofsCr: 30, totalIssueCr: 100, freshIssueShares: null, ofsShares: null, sellingShareholders: [], objectsOfIssue: [], notes: '', citations: [4] },
      financials: { unit: 'INR crore', periods: [], notes: '', citations: [] },
      valuation: { epsForPe: null, issuePeAtUpperBand: null, peers: [], notes: '', citations: [], issuePriceUsed: 100 },
      overview: { businessSummary: 'x', risks: [], growthDrivers: [], litigation: { material: false, summary: '', page: null }, customerConcentration: { level: 'unknown', summary: '', page: null }, citations: [] },
      narrative: { summary: 'Solid.', pros: [], cons: [] },
      disclaimer: 'Not investment advice.',
    };
    await getDb().insert(schema.drhpAnalysesTable).values({ documentId: 'doc_done', model: 'm', status: 'READY', result });
    const res = await POST(req({ symbol: 'DONECO' }, cookie));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.drhpScorecard.total).toBe(7);
    expect(json.data.issueStructure).toEqual({ freshIssueCr: 70, ofsCr: 30, totalSizeCr: 100 });
    expect(started).toEqual([]);
  });

  it('does not spend the hourly AI quota on reading a finished or missing analysis', async () => {
    await seedIpo({ symbol: 'NODOCCO', extra: {} });
    const { checkRateLimitDistributed } = await import('@/lib/security/rateLimiter');
    for (let i = 0; i < 40; i++) {
      expect((await POST(req({ symbol: 'NODOCCO' }, cookie))).status).toBe(404);
    }
    const quota = await checkRateLimitDistributed('user:usr_ret_02', 'ai');
    expect(quota.allowed).toBe(true);
    expect(quota.remaining).toBeGreaterThan(25);
  });

  it('explains when no RHP/DRHP exists, and asks signed-out users to sign in', async () => {
    await seedIpo({ symbol: 'NODOCCO', extra: {} });
    const none = await POST(req({ symbol: 'NODOCCO' }, cookie));
    expect(none.status).toBe(404);
    expect((await none.json()).error).toMatch(/No RHP or DRHP/);
    expect((await POST(req({ symbol: 'NODOCCO' }))).status).toBe(401);
  });
});
