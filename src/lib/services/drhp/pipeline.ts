import { and, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { IpoRepository, todayIst, type IpoRecord } from '@/lib/repositories/ipo.repository';
import { downloadOfferDocument, embedPendingChunks, getDocument, indexDocument, registerPdf } from './document.service';
import { runAndStoreAnalysis, type DrhpAnalysisResult } from './analyst.service';
import { AiQuotaError, env } from './config';

/**
 * Runs the DRHP analyst for every IPO automatically.
 *
 * - The offer document comes from the IPO's stored links: the RHP when filed, else the DRHP.
 *   When an RHP replaces the DRHP, the IPO is analysed again from the RHP.
 * - Documents are shared and system-owned (user_id 'system'), deduplicated by SHA-256.
 * - Candidates: open, upcoming (dated), closed, and listed in the last 30 days; open first.
 * - At most DRHP_AUTO_DAILY_LIMIT new analyses per IST day (default 5). A Gemini quota error
 *   stops the run; the next scheduled run continues where it left off.
 */

export const SYSTEM_OWNER = 'system';
const STALE_RUNNING_MS = 15 * 60_000;

/** Analyses running in this process (one per IPO). */
const inflight = new Map<string, Promise<IpoDrhpStatus>>();

export function isAnalysing(symbol: string): boolean {
  return inflight.has(symbol.toUpperCase());
}

export type DocKind = 'RHP' | 'DRHP';

export function offerDocumentFor(ipo: Pick<IpoRecord, 'extra'>): { url: string; kind: DocKind } | null {
  if (ipo.extra?.rhpUrl) return { url: ipo.extra.rhpUrl, kind: 'RHP' };
  if (ipo.extra?.drhpUrl) return { url: ipo.extra.drhpUrl, kind: 'DRHP' };
  return null;
}

export interface IpoDrhpStatus {
  symbol: string;
  state: 'READY' | 'PROCESSING' | 'FAILED' | 'NOT_STARTED' | 'NO_DOCUMENT';
  documentId: string | null;
  documentKind: DocKind | null;
  sourceUrl: string | null;
  pageCount: number | null;
  analysisId: number | null;
  analysedAt: string | null;
  error: string | null;
  /** The newest READY analysis for this IPO (may be from an older DRHP while the RHP is processed). */
  result: DrhpAnalysisResult | null;
  /** While PROCESSING: what is happening now. */
  stage: 'downloading' | 'indexing' | 'analysing' | null;
}

/** Documents for a symbol, newest first. */
async function docsFor(symbol: string) {
  return getDb()
    .select()
    .from(schema.drhpDocumentsTable)
    .where(and(eq(schema.drhpDocumentsTable.symbol, symbol), eq(schema.drhpDocumentsTable.userId, SYSTEM_OWNER)))
    .orderBy(desc(schema.drhpDocumentsTable.createdAt));
}

async function analysesFor(documentIds: string[]) {
  if (!documentIds.length) return [];
  return getDb()
    .select()
    .from(schema.drhpAnalysesTable)
    .where(inArray(schema.drhpAnalysesTable.documentId, documentIds))
    .orderBy(desc(schema.drhpAnalysesTable.createdAt));
}

export async function getIpoDrhpStatus(symbol: string): Promise<IpoDrhpStatus> {
  const sym = symbol.toUpperCase();
  const ipo = await IpoRepository.getBySymbol(sym);
  const wanted = ipo ? offerDocumentFor(ipo) : null;
  const docs = await docsFor(sym);
  const analyses = await analysesFor(docs.map((d) => d.id));

  const current = wanted ? docs.find((d) => d.sourceUrl === wanted.url) : docs[0];
  let currentAnalysis = current ? analyses.find((a) => a.documentId === current.id) : undefined;
  // A run that died mid-way (server restart) stays RUNNING: after 15 minutes treat it as failed.
  if (currentAnalysis?.status === 'RUNNING' && Date.now() - currentAnalysis.createdAt.getTime() > STALE_RUNNING_MS) {
    currentAnalysis = { ...currentAnalysis, status: 'FAILED', error: 'The previous analysis did not finish; it will be retried.' };
  }
  const newestReady = analyses.find((a) => a.status === 'READY');

  const running = inflight.has(sym);
  let state: IpoDrhpStatus['state'];
  if (!wanted && !docs.length) state = 'NO_DOCUMENT';
  else if (currentAnalysis?.status === 'READY') state = 'READY';
  else if (running) state = 'PROCESSING';
  else if (current?.status === 'FAILED' || currentAnalysis?.status === 'FAILED') state = 'FAILED';
  else if (current) state = current.status === 'READY' && !currentAnalysis ? 'NOT_STARTED' : 'PROCESSING';
  else state = 'NOT_STARTED';

  let stage: IpoDrhpStatus['stage'] = null;
  if (state === 'PROCESSING') {
    if (!current) stage = 'downloading';
    else if (current.status !== 'READY') stage = 'indexing';
    else stage = 'analysing';
  }

  return {
    symbol: sym,
    state,
    documentId: current?.id ?? null,
    documentKind: (current?.fileName as DocKind | null) ?? wanted?.kind ?? null,
    sourceUrl: current?.sourceUrl ?? wanted?.url ?? null,
    pageCount: current?.pageCount ?? null,
    analysisId: (currentAnalysis ?? newestReady)?.id ?? null,
    analysedAt: newestReady ? newestReady.updatedAt.toISOString() : null,
    error: (currentAnalysis?.status === 'FAILED' ? currentAnalysis.error : current?.status === 'FAILED' ? current.error : null) ?? null,
    result: (newestReady?.result as DrhpAnalysisResult | null) ?? null,
    stage,
  };
}

/** Latest READY rating per symbol, for the IPO cards (one query). */
export async function latestRatings(symbols: string[]): Promise<
  Map<string, { score: number; verdict: string; verdictLabel: string; analysedAt: string; documentKind: string | null }>
> {
  const out = new Map<string, { score: number; verdict: string; verdictLabel: string; analysedAt: string; documentKind: string | null }>();
  if (!symbols.length) return out;
  const rows = await getDb()
    .selectDistinctOn([schema.drhpDocumentsTable.symbol], {
      symbol: schema.drhpDocumentsTable.symbol,
      kind: schema.drhpDocumentsTable.fileName,
      result: schema.drhpAnalysesTable.result,
      updatedAt: schema.drhpAnalysesTable.updatedAt,
    })
    .from(schema.drhpAnalysesTable)
    .innerJoin(schema.drhpDocumentsTable, eq(schema.drhpDocumentsTable.id, schema.drhpAnalysesTable.documentId))
    .where(
      and(
        eq(schema.drhpAnalysesTable.status, 'READY'),
        eq(schema.drhpDocumentsTable.userId, SYSTEM_OWNER),
        isNotNull(schema.drhpDocumentsTable.symbol),
        inArray(schema.drhpDocumentsTable.symbol, symbols)
      )
    )
    .orderBy(schema.drhpDocumentsTable.symbol, desc(schema.drhpAnalysesTable.updatedAt));
  for (const r of rows) {
    const sc = (r.result as DrhpAnalysisResult | null)?.scorecard;
    if (!r.symbol || !sc) continue;
    out.set(r.symbol, {
      score: sc.total,
      verdict: sc.verdict,
      verdictLabel: sc.verdictLabel,
      analysedAt: r.updatedAt.toISOString(),
      documentKind: r.kind,
    });
  }
  return out;
}


/**
 * Downloads, indexes and analyses the current offer document of one IPO. Re-uses an indexed
 * document with the same URL or the same file hash; only re-runs the analysis when needed.
 */
export async function analyseIpo(symbol: string, opts: { force?: boolean } = {}): Promise<IpoDrhpStatus> {
  const sym = symbol.toUpperCase();
  const running = inflight.get(sym);
  if (running) return running;
  const job = (async () => {
    const ipo = await IpoRepository.getBySymbol(sym);
    if (!ipo) throw new Error(`IPO ${sym} not found.`);
    const wanted = offerDocumentFor(ipo);
    if (!wanted) return getIpoDrhpStatus(sym);

    const docs = await docsFor(sym);
    let doc = docs.find((d) => d.sourceUrl === wanted.url) ?? null;
    if (!doc) {
      const { bytes, finalUrl } = await downloadOfferDocument(wanted.url);
      const reg = await registerPdf({
        userId: SYSTEM_OWNER,
        bytes,
        fileName: wanted.kind,
        sourceUrl: wanted.url,
        symbol: sym,
        companyName: ipo.companyName,
      });
      doc = reg.document;
      void finalUrl;
      // Same file already registered under another URL/symbol: link this IPO to a copy of it.
      if (doc.symbol !== sym || doc.sourceUrl !== wanted.url) {
        await getDb()
          .update(schema.drhpDocumentsTable)
          .set({ symbol: sym, sourceUrl: wanted.url, fileName: wanted.kind, companyName: ipo.companyName, updatedAt: new Date() })
          .where(eq(schema.drhpDocumentsTable.id, doc.id));
        doc = (await getDocument(doc.id))!;
      }
    }
    if (doc.status !== 'READY') await indexDocument(doc.id);

    const existing = (await analysesFor([doc.id]))[0];
    if (opts.force || !existing || existing.status !== 'READY') await runAndStoreAnalysis(doc.id);
    return getIpoDrhpStatus(sym);
  })().finally(() => inflight.delete(sym));
  inflight.set(sym, job);
  return job;
}

export interface AutoRunReport {
  candidates: number;
  analysedToday: number;
  dailyLimit: number;
  processed: Array<{ symbol: string; state: string; error?: string }>;
  stoppedReason: string | null;
  /** Embeddings added this run to already-indexed documents (semantic search fills in over time). */
  embeddingsAdded: number;
}

/** Spends a small, paced embedding budget on one indexed document that still has gaps. */
async function topUpEmbeddings(maxChunks = 40): Promise<number> {
  const [doc] = await getDb()
    .select({ id: schema.drhpChunksTable.documentId })
    .from(schema.drhpChunksTable)
    .innerJoin(schema.drhpDocumentsTable, eq(schema.drhpDocumentsTable.id, schema.drhpChunksTable.documentId))
    .where(and(eq(schema.drhpDocumentsTable.userId, SYSTEM_OWNER), eq(schema.drhpDocumentsTable.status, 'READY'), sql`${schema.drhpChunksTable.embedding} is null`))
    .limit(1);
  if (!doc) return 0;
  const { embedded } = await embedPendingChunks(doc.id, { maxChunks });
  return embedded;
}

function priority(r: IpoRecord, today: string): number {
  if (r.status === 'Open') return 0;
  if (r.status === 'Upcoming') return 1;
  if (r.status === 'Closed') return 2;
  return 3 + (r.listingDate && r.listingDate < today ? 1 : 0);
}

/** IPOs that should have an analysis of their current offer document but do not yet. */
export async function pendingCandidates(now = new Date()): Promise<IpoRecord[]> {
  const today = todayIst(now);
  const monthAgo = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
  const all = await IpoRepository.listAll();
  const eligible = all.filter((r) => {
    if (!offerDocumentFor(r)) return false;
    if (r.status === 'Upcoming') return Boolean(r.openDate);
    if (r.status === 'Listed') return (r.listingDate ?? '') >= monthAgo;
    return true;
  });
  if (!eligible.length) return [];

  const docRows = await getDb()
    .select({ id: schema.drhpDocumentsTable.id, symbol: schema.drhpDocumentsTable.symbol, sourceUrl: schema.drhpDocumentsTable.sourceUrl, status: schema.drhpDocumentsTable.status, error: schema.drhpDocumentsTable.error })
    .from(schema.drhpDocumentsTable)
    .where(and(eq(schema.drhpDocumentsTable.userId, SYSTEM_OWNER), inArray(schema.drhpDocumentsTable.symbol, eligible.map((r) => r.symbol))));
  const ready = new Set(
    (await analysesFor(docRows.map((d) => d.id))).filter((a) => a.status === 'READY').map((a) => a.documentId)
  );
  // Documents that failed for a lasting reason (e.g. scanned PDF) are not retried automatically;
  // quota and network failures are.
  const failed = new Set(
    docRows
      .filter((d) => d.status === 'FAILED' && !/quota|timeout|network|fetch failed|ECONN/i.test(d.error || ''))
      .map((d) => `${d.symbol}|${d.sourceUrl}`)
  );
  const done = new Set(docRows.filter((d) => ready.has(d.id)).map((d) => `${d.symbol}|${d.sourceUrl}`));

  return eligible
    .filter((r) => {
      const key = `${r.symbol}|${offerDocumentFor(r)!.url}`;
      return !done.has(key) && !failed.has(key);
    })
    .sort((a, b) => priority(a, today) - priority(b, today) || String(a.openDate ?? '').localeCompare(String(b.openDate ?? '')));
}

/** Analyses started today (IST) for system documents, counting failures, against the daily cap. */
export async function analysesStartedToday(now = new Date()): Promise<number> {
  const startIst = new Date(`${todayIst(now)}T00:00:00+05:30`);
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.drhpAnalysesTable)
    .innerJoin(schema.drhpDocumentsTable, eq(schema.drhpDocumentsTable.id, schema.drhpAnalysesTable.documentId))
    .where(and(eq(schema.drhpDocumentsTable.userId, SYSTEM_OWNER), gte(schema.drhpAnalysesTable.createdAt, startIst)));
  return row?.n ?? 0;
}

export async function runAutoAnalyses(opts: { max?: number; now?: Date; analyse?: typeof analyseIpo } = {}): Promise<AutoRunReport> {
  const analyse = opts.analyse ?? analyseIpo;
  const dailyLimit = env().DRHP_AUTO_DAILY_LIMIT;
  const candidates = await pendingCandidates(opts.now);
  let analysedToday = await analysesStartedToday(opts.now);
  const report: AutoRunReport = { candidates: candidates.length, analysedToday, dailyLimit, processed: [], stoppedReason: null, embeddingsAdded: 0 };
  report.embeddingsAdded = await topUpEmbeddings().catch(() => 0);

  for (const ipo of candidates.slice(0, Math.max(1, opts.max ?? 1))) {
    if (analysedToday >= dailyLimit) {
      report.stoppedReason = `Daily limit of ${dailyLimit} analyses reached.`;
      break;
    }
    try {
      const status = await analyse(ipo.symbol);
      report.processed.push({ symbol: ipo.symbol, state: status.state });
    } catch (err) {
      report.processed.push({ symbol: ipo.symbol, state: 'FAILED', error: (err as Error).message.slice(0, 300) });
      if (err instanceof AiQuotaError) {
        report.stoppedReason = 'Gemini quota exhausted; will retry on the next run.';
        break;
      }
    }
    analysedToday++;
  }
  report.analysedToday = analysedToday;
  return report;
}
