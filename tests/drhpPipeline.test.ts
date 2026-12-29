import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestDatabase } from './helpers/testDb';
import { seedIpo } from './helpers/seed';

// Gemini mocked: embeddings can be switched to "quota exhausted" to prove full-text-only retrieval.
const state = vi.hoisted(() => ({ embedQuota: false, extractedPages: null as string[] | null, downloadError: null as Error | null }));
vi.mock('@/lib/services/drhp/document-parsing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/drhp/document-parsing')>();
  return {
    ...actual,
    extractPdfPages: vi.fn(async (data: Uint8Array) => state.extractedPages ?? actual.extractPdfPages(data)),
  };
});
vi.mock('@/lib/services/drhp/document.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/services/drhp/document.service')>();
  return {
    ...actual,
    downloadOfferDocument: vi.fn(async (url: string, depth?: number) => {
      if (state.downloadError) throw state.downloadError;
      return actual.downloadOfferDocument(url, depth);
    }),
  };
});
vi.mock('@/lib/services/drhp/gemini', async () => {
  const { AiQuotaError } = await import('@/lib/services/drhp/config');
  const vec = (text: string) => {
    const v = new Array(768).fill(0);
    for (const w of text.toLowerCase().split(/\W+/)) if (w) v[(w.charCodeAt(0) * 31 + w.length) % 768] += 1;
    const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / n);
  };
  return {
    EMBEDDING_DIMENSIONS: 768,
    embedTexts: vi.fn(async (texts: string[]) => {
      if (state.embedQuota) throw new AiQuotaError('Gemini');
      return texts.map(vec);
    }),
    generateJson: vi.fn(async () => ({})),
  };
});

const PAGES = [
  'RED HERRING PROSPECTUS. Fresh issue aggregating 300 crore and offer for sale aggregating 700 crore.',
  'OBJECTS OF THE OFFER. The net proceeds will be used for repayment of borrowings of 200 crore and capital expenditure.',
  'RISK FACTORS. Our top five customers contribute 60% of revenue; loss of any customer could adversely affect us.',
];

describe('DRHP pipeline', () => {
  let close: () => Promise<void>;
  beforeEach(async () => {
    state.embedQuota = false;
    state.extractedPages = null;
    state.downloadError = null;
    ({ close } = await createTestDatabase());
  });
  afterEach(async () => close());

  it('prefers the RHP over the DRHP', async () => {
    const { offerDocumentFor } = await import('@/lib/services/drhp/pipeline');
    expect(offerDocumentFor({ extra: { rhpUrl: 'https://www.bseindia.com/a.pdf', drhpUrl: 'https://www.sebi.gov.in/b.html' } })).toEqual({
      url: 'https://www.bseindia.com/a.pdf',
      kind: 'RHP',
    });
    expect(offerDocumentFor({ extra: { drhpUrl: 'https://www.sebi.gov.in/b.html' } })?.kind).toBe('DRHP');
    expect(offerDocumentFor({ extra: {} })).toBeNull();
  });

  it('finds the offer document through a known symbol alias (JIOPLAT is stored as JPL)', async () => {
    const { getIpoDrhpStatus, resolveIpo } = await import('@/lib/services/drhp/pipeline');
    await seedIpo({ id: 'ig_jpl', symbol: 'JPL', companyName: 'Jio Platforms Ltd.', extra: { rhpUrl: 'https://www.sebi.gov.in/jpl-rhp.html' } });

    const resolved = await resolveIpo('jioplat');
    expect(resolved.symbol).toBe('JPL');
    expect(resolved.ipo?.companyName).toBe('Jio Platforms Ltd.');

    const status = await getIpoDrhpStatus('JIOPLAT');
    expect(status.state).not.toBe('NO_DOCUMENT');
    expect(status.symbol).toBe('JPL');

    // A symbol with no row and no alias is still reported as having no document.
    expect((await getIpoDrhpStatus('NOSUCHIPO')).state).toBe('NO_DOCUMENT');
  });

  describe('finished analyses survive ticker and link changes', () => {
    const addDoc = async (d: { id: string; symbol: string; companyName: string; kind: 'RHP' | 'DRHP'; url: string; status?: string; error?: string; analysed?: boolean }) => {
      const { getDb, schema } = await import('@/db');
      await getDb().insert(schema.drhpDocumentsTable).values({
        id: d.id, userId: 'system', symbol: d.symbol, companyName: d.companyName, fileName: d.kind, sourceUrl: d.url,
        sha256: d.id.padEnd(64, '0'), status: d.status ?? 'READY', error: d.error ?? null, pageCount: 400,
      });
      if (d.analysed) await getDb().insert(schema.drhpAnalysesTable).values({ documentId: d.id, model: 'm', status: 'READY', result: { documentId: d.id } });
    };
    const dates = { openDate: '2020-01-01', closeDate: '2099-01-01', listingDate: '2099-01-05' };

    it('moves the documents when the exchange assigns the ticker, and does not analyse them again', async () => {
      const { adoptRenamedDocuments, getIpoDrhpStatus, pendingCandidates, latestRatings } = await import('@/lib/services/drhp/pipeline');
      await seedIpo({ id: 'ig_c', symbol: 'CONCEPTIA', companyName: 'Conceptia Technologies Ltd.', ...dates, extra: { rhpUrl: 'https://nsearchives.nseindia.com/RHP_CONCEPTIA.zip' } });
      await addDoc({ id: 'old_rhp', symbol: 'CONCEPTIATECHNOLOGIE', companyName: 'Conceptia Technologies Limited', kind: 'RHP', url: 'https://www.conceptia.in/rhp.pdf', analysed: true });
      expect((await getIpoDrhpStatus('CONCEPTIA')).state).toBe('NOT_STARTED');

      expect(await adoptRenamedDocuments()).toEqual([{ from: 'CONCEPTIATECHNOLOGIE', to: 'CONCEPTIA' }]);
      const status = await getIpoDrhpStatus('CONCEPTIA');
      expect(status).toMatchObject({ state: 'READY', documentId: 'old_rhp', documentKind: 'RHP' });
      expect((await pendingCandidates()).map((r) => r.symbol)).toEqual([]);
      expect(await latestRatings(['CONCEPTIA'])).toBeInstanceOf(Map);
      expect(await adoptRenamedDocuments()).toEqual([]); // running it again changes nothing
    });

    it('leaves documents alone when their symbol still exists or the name is ambiguous', async () => {
      const { adoptRenamedDocuments } = await import('@/lib/services/drhp/pipeline');
      await seedIpo({ id: 'ig_1', symbol: 'ALPHA', companyName: 'Alpha Ltd.' });
      await seedIpo({ id: 'ig_2', symbol: 'TWINA', companyName: 'Twin Foods Ltd.' });
      await seedIpo({ id: 'ig_3', symbol: 'TWINB', companyName: 'Twin Foods Ltd.' });
      await addDoc({ id: 'd_alpha', symbol: 'ALPHA', companyName: 'Twin Foods Ltd.', kind: 'RHP', url: 'https://a.example/1.pdf' });
      await addDoc({ id: 'd_twin', symbol: 'TWINFOODS', companyName: 'Twin Foods Ltd.', kind: 'RHP', url: 'https://a.example/2.pdf' });
      await addDoc({ id: 'd_none', symbol: 'GONE', companyName: 'Unknown Ltd.', kind: 'RHP', url: 'https://a.example/3.pdf' });
      expect(await adoptRenamedDocuments()).toEqual([]);
    });

    it('still analyses the RHP when only the DRHP has been analysed, and shows the DRHP result if the RHP cannot be read', async () => {
      const { getIpoDrhpStatus, pendingCandidates } = await import('@/lib/services/drhp/pipeline');
      const rhpUrl = 'https://nsearchives.nseindia.com/RHP_UPCO.zip';
      await seedIpo({ id: 'ig_u', symbol: 'UPCO', companyName: 'Up Co Ltd.', ...dates, extra: { rhpUrl, drhpUrl: 'https://www.sebi.gov.in/new.html' } });
      await addDoc({ id: 'u_drhp', symbol: 'UPCO', companyName: 'Up Co Ltd.', kind: 'DRHP', url: 'https://www.sebi.gov.in/old.html', analysed: true });
      expect((await getIpoDrhpStatus('UPCO')).state).toBe('NOT_STARTED');
      expect((await pendingCandidates()).map((r) => r.symbol)).toEqual(['UPCO']);

      await addDoc({ id: 'u_rhp', symbol: 'UPCO', companyName: 'Up Co Ltd.', kind: 'RHP', url: rhpUrl, status: 'FAILED', error: 'Could not download the document (Request timed out).' });
      expect(await getIpoDrhpStatus('UPCO')).toMatchObject({ state: 'READY', documentId: 'u_drhp', documentKind: 'DRHP' });
      expect((await pendingCandidates()).map((r) => r.symbol)).toEqual(['UPCO']); // the RHP is retried in the background
    });
  });

  it('queues open IPOs first, skips undated/old ones, and respects the daily cap', async () => {
    const { pendingCandidates, runAutoAnalyses } = await import('@/lib/services/drhp/pipeline');
    const today = new Date().toISOString().slice(0, 10);
    await seedIpo({ id: 'ig_open', symbol: 'OPENCO', openDate: '2020-01-01', closeDate: '2099-01-01', listingDate: '2099-01-05', extra: { rhpUrl: 'https://www.bseindia.com/o.pdf' } });
    await seedIpo({ id: 'ig_up', symbol: 'UPCO', openDate: '2099-01-01', closeDate: '2099-01-03', listingDate: '2099-01-08', extra: { drhpUrl: 'https://www.sebi.gov.in/u.html' } });
    await seedIpo({ id: 'ig_nodate', symbol: 'NODATE', openDate: null, closeDate: null, listingDate: null, extra: { drhpUrl: 'https://www.sebi.gov.in/n.html' } });
    await seedIpo({ id: 'ig_old', symbol: 'OLDCO', openDate: '2020-01-01', closeDate: '2020-01-03', listingDate: '2020-01-08', extra: { rhpUrl: 'https://www.bseindia.com/x.pdf' } });
    await seedIpo({ id: 'ig_none', symbol: 'NODOC', openDate: today, closeDate: '2099-01-01', listingDate: '2099-01-05', extra: {} });

    const queue = await pendingCandidates();
    expect(queue.map((r) => r.symbol)).toEqual(['OPENCO', 'UPCO']);

    process.env.DRHP_AUTO_DAILY_LIMIT = '1';
    const analysed: string[] = [];
    const analyse = vi.fn(async (symbol: string) => {
      analysed.push(symbol);
      // Simulate the analysis row the real pipeline writes, so the daily counter moves.
      const { getDb, schema } = await import('@/db');
      await getDb().insert(schema.drhpDocumentsTable).values({ id: `d_${symbol}`, userId: 'system', symbol, sha256: symbol.padEnd(64, '0'), status: 'READY' });
      await getDb().insert(schema.drhpAnalysesTable).values({ documentId: `d_${symbol}`, model: 'm', status: 'FAILED' });
      return { state: 'FAILED' } as never;
    });
    const first = await runAutoAnalyses({ max: 3, analyse });
    expect(analysed).toEqual(['OPENCO']);
    expect(first.stoppedReason).toMatch(/Daily limit of 1/);
    const second = await runAutoAnalyses({ max: 3, analyse });
    expect(second.processed).toEqual([]);
    expect(second.stoppedReason).toMatch(/Daily limit/);
    delete process.env.DRHP_AUTO_DAILY_LIMIT;
  });

  it('stops the run on a Gemini quota error', async () => {
    const { runAutoAnalyses } = await import('@/lib/services/drhp/pipeline');
    const { AiQuotaError } = await import('@/lib/services/drhp/config');
    await seedIpo({ id: 'ig_a', symbol: 'AAA', openDate: '2020-01-01', closeDate: '2099-01-01', listingDate: '2099-01-05', extra: { rhpUrl: 'https://www.bseindia.com/a.pdf' } });
    await seedIpo({ id: 'ig_b', symbol: 'BBB', openDate: '2020-01-02', closeDate: '2099-01-01', listingDate: '2099-01-05', extra: { rhpUrl: 'https://www.bseindia.com/b.pdf' } });
    const analyse = vi.fn(async () => {
      throw new AiQuotaError('Gemini');
    });
    const report = await runAutoAnalyses({ max: 2, analyse });
    expect(analyse).toHaveBeenCalledTimes(1);
    expect(report.stoppedReason).toMatch(/quota/);
  });

  it('indexes for full-text search even when embeddings are out of quota, and still retrieves', async () => {
    const { getDb, schema } = await import('@/db');
    const { indexDocument, getSectionOutline } = await import('@/lib/services/drhp/document.service');
    const { retrieveMany, orTsQuery } = await import('@/lib/services/drhp/retriever');
    await getDb().insert(schema.drhpDocumentsTable).values({ id: 'doc', userId: 'system', symbol: 'X', sha256: 'y'.repeat(64), pageCount: 3 });
    await getDb().insert(schema.drhpPagesTable).values(PAGES.map((text, i) => ({ documentId: 'doc', pageNumber: i + 1, text })));

    state.embedQuota = true;
    const { chunks, embedded } = await indexDocument('doc');
    expect(chunks).toBeGreaterThan(0);
    expect(embedded).toBe(0);
    const [doc] = await getDb().select().from(schema.drhpDocumentsTable);
    expect(doc.status).toBe('READY');

    // Chapter outline for the DRHP Chapters tab: grouped by section, in page order, with real spans.
    const outline = await getSectionOutline('doc');
    expect(outline.length).toBeGreaterThan(0);
    expect(outline.reduce((n, o) => n + o.chunks, 0)).toBe(chunks);
    for (let i = 1; i < outline.length; i++) expect(outline[i].pageStart).toBeGreaterThanOrEqual(outline[i - 1].pageStart);
    expect(outline.every((o) => o.pageEnd >= o.pageStart)).toBe(true);
    expect(await getSectionOutline('missing')).toEqual([]);

    // Long natural-language query: any word may match (OR), not all words in one chunk.
    expect(orTsQuery('objects of the offer net proceeds utilisation')).toBe('objects | offer | net | proceeds | utilisation');
    const hits = await retrieveMany('doc', ['net proceeds utilisation repayment borrowings'], { maxChunks: 3 });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].content).toMatch(/net proceeds/);
    expect(await retrieveMany('doc', ['zzzz qqqq'], { maxChunks: 3 })).toEqual([]);
  });

  it('rejects PDFs whose text falls below 2000 usable chars after cleaning, and stores cleaned pages when valid', async () => {
    const { getDb, schema } = await import('@/db');
    const { registerPdf } = await import('@/lib/services/drhp/document.service');
    const { BadRequestError } = await import('@/lib/services/drhp/config');

    // Raw text exceeds 2000 chars only because of NUL bytes and lone surrogates.
    state.extractedPages = [`${'\u0000'.repeat(1500)}${'\uD800'.repeat(700)}short text`];
    await expect(
      registerPdf({ userId: 'system', bytes: Buffer.from('%PDF-1.4\nempty-after-clean') })
    ).rejects.toThrowError(BadRequestError);
    expect(await getDb().select().from(schema.drhpDocumentsTable)).toEqual([]);
    expect(await getDb().select().from(schema.drhpPagesTable)).toEqual([]);

    const usable = 'Offer details and risk factors '.repeat(80);
    state.extractedPages = [`\u0000${usable}\uD800`, `Second\u0000Page`];
    const { document, reused } = await registerPdf({
      userId: 'system',
      bytes: Buffer.from('%PDF-1.4\nvalid-cleaned'),
      symbol: 'CLEANCO',
    });
    expect(reused).toBe(false);
    expect(document.pageCount).toBe(2);
    const storedPages = await getDb()
      .select()
      .from(schema.drhpPagesTable)
      .orderBy(schema.drhpPagesTable.pageNumber);
    expect(storedPages.map((p) => p.text)).toEqual([usable, 'SecondPage']);
  });

  it('keeps transient HTTP 503 failures eligible in pendingCandidates while excluding lasting failures', async () => {
    const { getDb, schema } = await import('@/db');
    const { pendingCandidates } = await import('@/lib/services/drhp/pipeline');
    await seedIpo({
      id: 'ig_503',
      symbol: 'RETRY503',
      openDate: '2020-01-01',
      closeDate: '2099-01-01',
      listingDate: '2099-01-05',
      extra: { rhpUrl: 'https://www.bseindia.com/retry503.pdf' },
    });
    await seedIpo({
      id: 'ig_perm',
      symbol: 'PERMFAIL',
      openDate: '2020-01-01',
      closeDate: '2099-01-01',
      listingDate: '2099-01-05',
      extra: { rhpUrl: 'https://www.bseindia.com/permfail.pdf' },
    });
    await getDb().insert(schema.drhpDocumentsTable).values([
      {
        id: 'd_503',
        userId: 'system',
        symbol: 'RETRY503',
        sourceUrl: 'https://www.bseindia.com/retry503.pdf',
        sha256: '1'.repeat(64),
        status: 'FAILED',
        error: 'Could not download the document (HTTP 503).',
      },
      {
        id: 'd_perm',
        userId: 'system',
        symbol: 'PERMFAIL',
        sourceUrl: 'https://www.bseindia.com/permfail.pdf',
        sha256: '2'.repeat(64),
        status: 'FAILED',
        error: 'The downloaded file is not a PDF.',
      },
    ]);

    const queue = await pendingCandidates();
    expect(queue.map((r) => r.symbol)).toEqual(['RETRY503']);
  });

  it('prevents a repeatedly failing candidate from starving healthy lower-priority candidates while still retrying failures', async () => {
    const { getDb, schema } = await import('@/db');
    const { pendingCandidates, runAutoAnalyses } = await import('@/lib/services/drhp/pipeline');

    await seedIpo({
      id: 'ig_fail_open',
      symbol: 'FAILOPEN',
      openDate: '2020-01-01',
      closeDate: '2099-01-01',
      listingDate: '2099-01-05',
      extra: { rhpUrl: 'https://www.bseindia.com/failopen.pdf' },
    });
    await seedIpo({
      id: 'ig_fail_older',
      symbol: 'FAILOLDER',
      openDate: '2099-01-02',
      closeDate: '2099-01-04',
      listingDate: '2099-01-08',
      extra: { rhpUrl: 'https://www.bseindia.com/failolder.pdf' },
    });
    await seedIpo({
      id: 'ig_healthy',
      symbol: 'HEALTHY',
      openDate: '2099-01-03',
      closeDate: '2099-01-05',
      listingDate: '2099-01-09',
      extra: { rhpUrl: 'https://www.bseindia.com/healthy.pdf' },
    });

    // Simulate FAILOPEN failing more recently than FAILOLDER, while HEALTHY has never been attempted.
    const olderTime = new Date('2026-12-01T00:00:00Z');
    const newerTime = new Date('2026-12-01T06:00:00Z');
    await getDb().insert(schema.drhpDocumentsTable).values([
      {
        id: 'd_fail_open',
        userId: 'system',
        symbol: 'FAILOPEN',
        sourceUrl: 'https://www.bseindia.com/failopen.pdf',
        sha256: '3'.repeat(64),
        status: 'FAILED',
        error: 'Could not download the document (HTTP 503).',
        updatedAt: newerTime,
      },
      {
        id: 'd_fail_older',
        userId: 'system',
        symbol: 'FAILOLDER',
        sourceUrl: 'https://www.bseindia.com/failolder.pdf',
        sha256: '4'.repeat(64),
        status: 'FAILED',
        error: 'Could not download the document (HTTP 503).',
        updatedAt: olderTime,
      },
    ]);

    // Fresh HEALTHY runs before transient failures, and failures rotate oldest-first.
    const initialQueue = await pendingCandidates();
    expect(initialQueue.map((r) => r.symbol)).toEqual(['HEALTHY', 'FAILOLDER', 'FAILOPEN']);

    // Even if candidates[0] throws a transient error on the current run with max: 1, the next candidate gets a turn.
    const seen: string[] = [];
    const analyse = vi.fn(async (symbol: string) => {
      seen.push(symbol);
      if (symbol === 'HEALTHY') throw new Error('fetch failed (ECONNRESET)');
      return { state: 'READY' } as never;
    });
    const report = await runAutoAnalyses({ max: 1, analyse });
    expect(seen).toEqual(['HEALTHY', 'FAILOLDER']);
    expect(report.processed.map((p) => [p.symbol, p.state])).toEqual([
      ['HEALTHY', 'FAILED'],
      ['FAILOLDER', 'READY'],
    ]);
  });

  it('counts persisted FAILED rows from runAndStoreAnalysis non-AiQuotaError rejections against the daily limit', async () => {
    const { getDb, schema } = await import('@/db');
    const { runAndStoreAnalysis } = await import('@/lib/services/drhp/analyst.service');
    const { runAutoAnalyses } = await import('@/lib/services/drhp/pipeline');

    await seedIpo({
      id: 'ig_lim_a',
      symbol: 'LIMA',
      openDate: '2020-01-01',
      closeDate: '2099-01-01',
      listingDate: '2099-01-05',
      extra: { rhpUrl: 'https://www.bseindia.com/lima.pdf' },
    });
    await seedIpo({
      id: 'ig_lim_b',
      symbol: 'LIMB',
      openDate: '2099-01-02',
      closeDate: '2099-01-03',
      listingDate: '2099-01-08',
      extra: { rhpUrl: 'https://www.bseindia.com/limb.pdf' },
    });
    await getDb().insert(schema.drhpDocumentsTable).values({
      id: 'doc_lima',
      userId: 'system',
      symbol: 'LIMA',
      sourceUrl: 'https://www.bseindia.com/lima.pdf',
      sha256: '5'.repeat(64),
      status: 'UPLOADED',
    });

    process.env.DRHP_AUTO_DAILY_LIMIT = '1';
    try {
      const seen: string[] = [];
      const analyse = vi.fn(async (symbol: string) => {
        seen.push(symbol);
        if (symbol === 'LIMA') {
          await runAndStoreAnalysis('doc_lima');
        }
        return { state: 'READY' } as never;
      });

      const report = await runAutoAnalyses({ max: 3, analyse });
      expect(seen).toEqual(['LIMA']);
      expect(report.analysedToday).toBe(1);
      expect(report.stoppedReason).toMatch(/Daily limit of 1/);
      expect(report.processed).toHaveLength(1);
      expect(report.processed[0]).toMatchObject({ symbol: 'LIMA', state: 'FAILED' });
    } finally {
      delete process.env.DRHP_AUTO_DAILY_LIMIT;
    }
  });

  it('only counts READY statuses toward the success target while continuing past PROCESSING and FAILED', async () => {
    const { runAutoAnalyses } = await import('@/lib/services/drhp/pipeline');

    await seedIpo({ id: 'ig_p', symbol: 'PROCCO', openDate: '2020-01-01', closeDate: '2099-01-01', listingDate: '2099-01-05', extra: { rhpUrl: 'https://www.bseindia.com/p.pdf' } });
    await seedIpo({ id: 'ig_f', symbol: 'FAILCO', openDate: '2099-01-02', closeDate: '2099-01-03', listingDate: '2099-01-08', extra: { rhpUrl: 'https://www.bseindia.com/f.pdf' } });
    await seedIpo({ id: 'ig_r', symbol: 'READYCO', openDate: '2099-01-03', closeDate: '2099-01-04', listingDate: '2099-01-09', extra: { rhpUrl: 'https://www.bseindia.com/r.pdf' } });
    await seedIpo({ id: 'ig_e', symbol: 'EXTRACO', openDate: '2099-01-04', closeDate: '2099-01-05', listingDate: '2099-01-10', extra: { rhpUrl: 'https://www.bseindia.com/e.pdf' } });

    const seen: string[] = [];
    const analyse = vi.fn(async (symbol: string) => {
      seen.push(symbol);
      if (symbol === 'PROCCO') return { state: 'PROCESSING' } as never;
      if (symbol === 'FAILCO') return { state: 'FAILED' } as never;
      return { state: 'READY' } as never;
    });

    const report = await runAutoAnalyses({ max: 1, analyse });
    expect(seen).toEqual(['PROCCO', 'FAILCO', 'READYCO']);
    expect(report.processed.map((p) => [p.symbol, p.state])).toEqual([
      ['PROCCO', 'PROCESSING'],
      ['FAILCO', 'FAILED'],
      ['READYCO', 'READY'],
    ]);
  });

  it('persists a retryable failure timestamp on analyseIpo download exceptions so pendingCandidates rotates it', async () => {
    const { getDb, schema } = await import('@/db');
    const { eq } = await import('drizzle-orm');
    const { analyseIpo, isLastingFailure, pendingCandidates } = await import('@/lib/services/drhp/pipeline');

    await seedIpo({
      id: 'ig_dl_a',
      symbol: 'DLFAIL',
      openDate: '2020-01-01',
      closeDate: '2099-01-01',
      listingDate: '2099-01-05',
      extra: { rhpUrl: 'https://www.bseindia.com/dlfail.pdf' },
    });
    await seedIpo({
      id: 'ig_dl_b',
      symbol: 'DLOTHER',
      openDate: '2099-01-02',
      closeDate: '2099-01-04',
      listingDate: '2099-01-08',
      extra: { rhpUrl: 'https://www.bseindia.com/dlother.pdf' },
    });
    await seedIpo({
      id: 'ig_dl_c',
      symbol: 'DLOLDER',
      openDate: '2099-01-03',
      closeDate: '2099-01-05',
      listingDate: '2099-01-09',
      extra: { rhpUrl: 'https://www.bseindia.com/dlolder.pdf' },
    });

    const olderTime = new Date(Date.now() - 60_000);
    await getDb().insert(schema.drhpDocumentsTable).values({
      id: 'd_dl_older',
      userId: 'system',
      symbol: 'DLOLDER',
      sourceUrl: 'https://www.bseindia.com/dlolder.pdf',
      sha256: '6'.repeat(64),
      status: 'FAILED',
      error: 'Could not download the document (HTTP 503).',
      updatedAt: olderTime,
    });

    state.downloadError = new Error('socket hang up');
    await expect(analyseIpo('DLFAIL')).rejects.toThrow('socket hang up');

    const [recorded] = await getDb().select().from(schema.drhpDocumentsTable).where(eq(schema.drhpDocumentsTable.symbol, 'DLFAIL'));
    expect(recorded).toBeTruthy();
    expect(recorded.status).toBe('FAILED');
    expect(isLastingFailure(recorded.error)).toBe(false);
    expect(recorded.updatedAt.getTime()).toBeGreaterThan(olderTime.getTime());

    // Never-failed DLOTHER comes first, then older failure DLOLDER, then freshly-failed DLFAIL.
    expect((await pendingCandidates()).map((r) => r.symbol)).toEqual(['DLOTHER', 'DLOLDER', 'DLFAIL']);

    // Re-failing DLOLDER refreshes its updatedAt, rotating DLFAIL ahead of DLOLDER.
    await new Promise((r) => setTimeout(r, 5));
    await expect(analyseIpo('DLOLDER')).rejects.toThrow('socket hang up');
    const [refreshed] = await getDb().select().from(schema.drhpDocumentsTable).where(eq(schema.drhpDocumentsTable.id, 'd_dl_older'));
    expect(refreshed.updatedAt.getTime()).toBeGreaterThan(recorded.updatedAt.getTime());
    expect((await pendingCandidates()).map((r) => r.symbol)).toEqual(['DLOTHER', 'DLFAIL', 'DLOLDER']);
  });

  it('does not consume daily analysis budget on document-only failures that do not persist an analysis row', async () => {
    const { getDb, schema } = await import('@/db');
    const { BadRequestError } = await import('@/lib/services/drhp/config');
    const { analyseIpo, runAutoAnalyses } = await import('@/lib/services/drhp/pipeline');

    await seedIpo({
      id: 'ig_doconly_fail',
      symbol: 'DOCFAIL',
      openDate: '2020-01-01',
      closeDate: '2099-01-01',
      listingDate: '2099-01-05',
      extra: { rhpUrl: 'https://www.bseindia.com/docfail.pdf' },
    });
    await seedIpo({
      id: 'ig_doconly_next',
      symbol: 'DOCNEXT',
      openDate: '2099-01-02',
      closeDate: '2099-01-03',
      listingDate: '2099-01-08',
      extra: { rhpUrl: 'https://www.bseindia.com/docnext.pdf' },
    });

    state.downloadError = new BadRequestError('The downloaded file is not a PDF.');
    process.env.DRHP_AUTO_DAILY_LIMIT = '1';
    try {
      const seen: string[] = [];
      const analyse = vi.fn(async (symbol: string) => {
        seen.push(symbol);
        if (symbol === 'DOCFAIL') {
          // Real analyseIpo records a FAILED document row and returns FAILED status without inserting into drhp_analyses.
          return analyseIpo(symbol);
        }
        await getDb().insert(schema.drhpDocumentsTable).values({
          id: `d_${symbol}`,
          userId: 'system',
          symbol,
          sha256: symbol.padEnd(64, '1'),
          status: 'READY',
        });
        await getDb().insert(schema.drhpAnalysesTable).values({
          documentId: `d_${symbol}`,
          model: 'm',
          status: 'READY',
        });
        return { state: 'READY' } as never;
      });

      const report = await runAutoAnalyses({ max: 1, analyse });
      expect(seen).toEqual(['DOCFAIL', 'DOCNEXT']);
      expect(report.analysedToday).toBe(1);
      expect(report.processed.map((p) => [p.symbol, p.state])).toEqual([
        ['DOCFAIL', 'PROCESSING'],
        ['DOCNEXT', 'READY'],
      ]);
    } finally {
      delete process.env.DRHP_AUTO_DAILY_LIMIT;
    }
  });
});

describe('DRHP results in the existing analyst screen', () => {
  it('maps the 4-factor result with page citations and dashes for unknown values', async () => {
    const { toUiAnalysis, toUiAnswer } = await import('@/lib/services/drhp/legacyView');
    const result = {
      documentId: 'd', symbol: 'ABC', companyName: 'ABC Ltd', generatedAt: '2026-12-01T00:00:00Z', model: 'gemini-flash-latest',
      scorecard: { total: 6.5, verdict: 'APPLY_FOR_LISTING_GAINS', verdictLabel: 'Apply for listing gains', factors: [
        { key: 'offer', label: 'OFS vs fresh issue', score: 1, max: 2.5, reasons: ['70% OFS'], metrics: {} },
        { key: 'financials', label: 'Cash flow & P&L', score: 2, max: 2.5, reasons: ['Profit grew'], metrics: {} },
      ] },
      offer: { freshIssueCr: 300, ofsCr: 700, totalIssueCr: 1000, freshIssueShares: null, ofsShares: null, sellingShareholders: [], objectsOfIssue: [{ purpose: 'Repay debt', amountCr: 200 }], notes: '', citations: [3] },
      financials: { unit: 'INR crore', periods: [
        { label: 'FY24', isFullYear: true, revenueCr: 500, ebitdaCr: 80, patCr: 40, cfoCr: 45, totalDebtCr: null, netWorthCr: 300, ronwPct: 13, epsBasic: 4 },
        { label: 'FY25', isFullYear: true, revenueCr: 605, ebitdaCr: 100, patCr: 55, cfoCr: 50, totalDebtCr: null, netWorthCr: 350, ronwPct: 15, epsBasic: 5 },
      ], notes: '', citations: [5] },
      valuation: { epsForPe: 5, issuePeAtUpperBand: null, peers: [], notes: '', citations: [7], issuePriceUsed: 100 },
      overview: { businessSummary: 'Makes widgets.', risks: [{ title: 'Concentration', detail: 'Top 5 = 60%', severity: 'high', page: 2 }], growthDrivers: [], litigation: { material: false, summary: 'None material', page: 9 }, customerConcentration: { level: 'high', summary: '', page: 2 }, citations: [2] },
      narrative: { summary: 'Fair business.', pros: [{ point: 'Growing profits', page: 6 }], cons: [{ point: 'Mostly OFS', page: 3 }] },
      disclaimer: 'Not investment advice.',
    };
    const ui = toUiAnalysis({ symbol: 'ABC', state: 'READY', documentId: 'd', documentKind: 'RHP', sourceUrl: 'u', pageCount: 412, analysisId: 1, analysedAt: '', error: null, result: result as never, stage: null });
    expect(ui.verdict).toBe('Neutral');
    expect(ui.verdictReason).toMatch(/6\.5\/10/);
    expect(ui.confidenceScore).toBe(65);
    expect(ui.financials.revenueCagr).toBe('21.0%');
    expect(ui.financials.debtToEquity).toBe('—');
    expect(ui.financials.peRatio).toBe('20.0x');
    expect(ui.financials.industryPe).toBe('—');
    expect(ui.topStrengths[0]).toBe('Growing profits (p. 6)');
    expect(ui.issueStructure).toEqual({ freshIssueCr: 300, ofsCr: 700, totalSizeCr: 1000 });
    expect(ui.citations?.some((c) => c.pageNumber === 2 && c.claim === 'Concentration')).toBe(true);
    expect(ui.drhpScorecard?.total).toBe(6.5);

    // Forensic matrix: one row per factor (scaled to 0-100) plus the litigation and concentration disclosures.
    expect(ui.forensicRiskMatrix?.map((m) => [m.category, m.rating, m.score, m.citationPage])).toEqual([
      ['OFS vs fresh issue', 'MEDIUM', 40, 3],
      ['Cash flow & P&L', 'LOW', 80, 5],
      ['Outstanding litigation', 'LOW', undefined, 9],
      ['Customer / supplier concentration', 'HIGH', undefined, 2],
    ]);
    expect(ui.sections).toEqual([]); // no chapter index passed

    const withOutline = toUiAnalysis(
      { symbol: 'ABC', state: 'READY', documentId: 'd', documentKind: 'RHP', sourceUrl: 'u', pageCount: 412, analysisId: 1, analysedAt: '', error: null, result: result as never, stage: null },
      undefined,
      [
        { section: 'cover', pageStart: 1, pageEnd: 1, chunks: 2 },
        { section: 'risk_factors', pageStart: 2, pageEnd: 2, chunks: 4 },
        { section: 'the_offer', pageStart: 3, pageEnd: 4, chunks: 3 },
        { section: 'financial_statements', pageStart: 5, pageEnd: 6, chunks: 6 },
        { section: 'litigation', pageStart: 9, pageEnd: 9, chunks: 1 },
        { section: 'other', pageStart: 10, pageEnd: 12, chunks: 5 },
      ]
    );
    const secs = withOutline.sections ?? [];
    expect(secs.map((s) => [s.chapterNumber, s.title, s.pageRange, s.riskRating])).toEqual([
      [1, 'Cover & Summary', 'Page 1', 'LOW'],
      [2, 'Risk Factors', 'Page 2', 'HIGH'],
      [3, 'The Offer', 'Pages 3–4', 'MEDIUM'],
      [4, 'Restated Financial Information', 'Pages 5–6', 'LOW'],
      [5, 'Outstanding Litigation', 'Page 9', 'LOW'],
    ]);
    expect(secs[1].keyFindings).toContain('Risk (high): Concentration (p. 2)');
    expect(secs[2].keyFindings).toEqual(expect.arrayContaining(['Fresh issue: ₹300 Cr', 'Offer for sale: ₹700 Cr', 'Concern: Mostly OFS (p. 3)']));
    expect(secs[3].keyFindings).toEqual(expect.arrayContaining(['Strength: Growing profits (p. 6)']));
    expect(secs[4].summary).toBe('None material');
    expect(secs[0].summary).toMatch(/2 passages indexed/);

    const a = toUiAnswer('Use of proceeds?', { found: false, answer: 'Not in the excerpts.', pages: [], sources: [{ pageStart: 2, pageEnd: 2, section: 'objects_of_offer', excerpt: 'x' }] });
    expect(a.notFound).toBe(true);
    expect(a.retrievedChunks?.[0].pageNumber).toBe(2);
  });
});
