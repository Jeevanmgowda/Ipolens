import { and, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { IpoRepository, todayIst, type IpoRecord } from '@/lib/repositories/ipo.repository';
import { downloadOfferDocument, embedPendingChunks, getDocument, indexDocument, registerPdf } from './document.service';
import { runAndStoreAnalysis, type DrhpAnalysisResult } from './analyst.service';
import { AiQuotaError, BadRequestError, env } from './config';
import { KNOWN_SYMBOL_ALIASES } from '@/lib/utils/ipoDeduplication';
import { normalizeCompanyName } from '@/lib/ingestion/bse';
import crypto from 'crypto';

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

/**
 * The IPO row for a symbol, following known aliases when the symbol itself is not stored
 * (the app calls Jio Platforms JIOPLAT; the feed stores it as JPL). The returned symbol is the
 * stored one, so documents and analyses stay keyed to a single symbol.
 */
export async function resolveIpo(symbol: string): Promise<{ symbol: string; ipo: IpoRecord | null }> {
  const sym = symbol.toUpperCase().trim();
  const direct = await IpoRepository.getBySymbol(sym);
  if (direct) return { symbol: sym, ipo: direct };
  for (const alias of KNOWN_SYMBOL_ALIASES[sym] ?? []) {
    const ipo = await IpoRepository.getBySymbol(alias);
    if (ipo) return { symbol: ipo.symbol.toUpperCase(), ipo };
  }
  return { symbol: sym, ipo: null };
}

export type DocKind = 'RHP' | 'DRHP';

export function offerDocumentFor(ipo: Pick<IpoRecord, 'extra'>): { url: string; kind: DocKind } | null {
  if (ipo.extra?.rhpUrl) return { url: ipo.extra.rhpUrl, kind: 'RHP' };
  if (ipo.extra?.drhpUrl) return { url: ipo.extra.drhpUrl, kind: 'DRHP' };
  return null;
}

/** Offer documents to try, in order: the RHP, then the DRHP. */
export function offerDocumentsFor(ipo: Pick<IpoRecord, 'extra'>): Array<{ url: string; kind: DocKind }> {
  const out: Array<{ url: string; kind: DocKind }> = [];
  if (ipo.extra?.rhpUrl) out.push({ url: ipo.extra.rhpUrl, kind: 'RHP' });
  if (ipo.extra?.drhpUrl && ipo.extra.drhpUrl !== ipo.extra?.rhpUrl) out.push({ url: ipo.extra.drhpUrl, kind: 'DRHP' });
  return out;
}

/** A failure that will not go away by retrying (wrong file type, host not allowed, scanned PDF). */
export function isLastingFailure(error: string | null | undefined): boolean {
  return Boolean(error) && !/quota|timeout|timed out|network|fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|\b429\b|503|502|500|high demand|did not finish/i.test(error || '');
}

/**
 * How long a "lasting" failure is trusted. Exchanges re-upload files, links get fixed and download
 * code improves, so an unusable document is tried again after this long instead of never.
 */
export const LASTING_FAILURE_TTL_MS = 12 * 60 * 60_000;

/** A document row that should be skipped now: it failed for a lasting reason, recently. */
export function isSkippableFailure(
  d: { status: string; error: string | null; updatedAt?: Date | null },
  now = Date.now()
): boolean {
  if (d.status !== 'FAILED' || !isLastingFailure(d.error)) return false;
  return !d.updatedAt || now - d.updatedAt.getTime() < LASTING_FAILURE_TTL_MS;
}

/** The document to use now: the first candidate that has not failed for a lasting reason. */
export function effectiveOfferDocument(
  ipo: Pick<IpoRecord, 'extra'>,
  docs: Array<{ sourceUrl: string | null; status: string; error: string | null; updatedAt?: Date | null }>,
  now = Date.now()
): { url: string; kind: DocKind } | null {
  const failed = new Set(docs.filter((d) => isSkippableFailure(d, now)).map((d) => d.sourceUrl));
  return offerDocumentsFor(ipo).find((c) => !failed.has(c.url)) ?? null;
}

type DocRow = typeof schema.drhpDocumentsTable.$inferSelect;

/**
 * An already analysed document that makes analysing `wanted` unnecessary: an RHP analysis covers any
 * link to the RHP or the older DRHP, a DRHP analysis covers any link to the DRHP. Feeds move the same
 * prospectus between the company's site, SEBI and the exchanges, so a new link is not a new document.
 */
export function coveringDocument<T extends Pick<DocRow, 'id' | 'fileName'>>(
  wanted: { kind: DocKind } | null,
  docs: T[],
  isAnalysed: (documentId: string) => boolean
): T | null {
  if (!wanted) return null;
  const analysed = docs.filter((d) => isAnalysed(d.id));
  return analysed.find((d) => d.fileName === 'RHP') ?? (wanted.kind === 'DRHP' ? analysed.find((d) => d.fileName === 'DRHP') : undefined) ?? null;
}

/**
 * Moves documents to an IPO's present symbol. Before an exchange assigns the ticker the feed invents
 * a symbol from the name (CONCEPTIATECHNOLOGIE, later CONCEPTIA), and documents are stored by symbol,
 * so without this a finished analysis is lost on the day the ticker appears. Only documents whose
 * symbol no longer exists move, and only when exactly one IPO has the same company name.
 */
export async function adoptRenamedDocuments(): Promise<Array<{ from: string; to: string }>> {
  const ipos = await IpoRepository.listAll();
  const symbols = new Set(ipos.map((r) => r.symbol.toUpperCase()));
  const byName = new Map<string, Set<string>>();
  for (const r of ipos) {
    const name = normalizeCompanyName(r.companyName);
    if (name) byName.set(name, (byName.get(name) ?? new Set()).add(r.symbol.toUpperCase()));
  }
  const t = schema.drhpDocumentsTable;
  const docs = await getDb()
    .select({ id: t.id, symbol: t.symbol, companyName: t.companyName })
    .from(t)
    .where(and(eq(t.userId, SYSTEM_OWNER), isNotNull(t.symbol), isNotNull(t.companyName)));
  const moved: Array<{ from: string; to: string }> = [];
  for (const d of docs) {
    if (symbols.has(d.symbol!.toUpperCase())) continue;
    const targets = [...(byName.get(normalizeCompanyName(d.companyName!)) ?? [])];
    if (targets.length !== 1) continue;
    await getDb().update(t).set({ symbol: targets[0] }).where(eq(t.id, d.id));
    moved.push({ from: d.symbol!, to: targets[0] });
  }
  return moved;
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
  const { symbol: sym, ipo } = await resolveIpo(symbol);
  const docs = await docsFor(sym);
  const wanted = ipo ? effectiveOfferDocument(ipo, docs) : null;
  const analyses = await analysesFor(docs.map((d) => d.id));

  const readyIds = new Set(analyses.filter((a) => a.status === 'READY').map((a) => a.documentId));
  const covering = coveringDocument(wanted, docs, (id) => readyIds.has(id));
  let current = covering ?? (wanted ? docs.find((d) => d.sourceUrl === wanted.url) : docs[0]);
  let currentAnalysis = current
    ? analyses.find((a) => a.documentId === current!.id && (!covering || a.status === 'READY'))
    : undefined;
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

  // The newer document could not be read (e.g. an exchange refused the download): keep showing the
  // finished analysis, labelled with its own document. The background queue retries the newer one.
  if (state === 'FAILED' && newestReady) {
    current = docs.find((d) => d.id === newestReady.documentId) ?? current;
    currentAnalysis = newestReady;
    state = 'READY';
  }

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
  const { symbol: sym, ipo } = await resolveIpo(symbol);
  const running = inflight.get(sym);
  if (running) return running;
  const job = (async () => {
    const t0 = Date.now();
    const timings: Record<string, number> = {};
    const mark = (stage: string, since: number) => {
      timings[stage] = Date.now() - since;
    };
    if (!ipo) throw new Error(`IPO ${sym} not found.`);
    if (!offerDocumentsFor(ipo).length) return getIpoDrhpStatus(sym);

    const docs = await docsFor(sym);
    if (!opts.force) {
      const readyIds = new Set((await analysesFor(docs.map((d) => d.id))).filter((a) => a.status === 'READY').map((a) => a.documentId));
      if (coveringDocument(offerDocumentFor(ipo), docs, (id) => readyIds.has(id))) return getIpoDrhpStatus(sym);
    }
    let doc: Awaited<ReturnType<typeof docsFor>>[number] | null = null;
    // RHP first, then DRHP: a document that cannot be used (e.g. not a PDF, host not allowed) is
    // recorded as FAILED so later runs go straight to the next one.
    for (const wanted of offerDocumentsFor(ipo)) {
      const known = docs.find((d) => d.sourceUrl === wanted.url);
      if (known && isSkippableFailure(known)) continue;
      if (known && known.status !== 'FAILED') {
        doc = known;
        break;
      }
      try {
        let t = Date.now();
        const { bytes } = await downloadOfferDocument(wanted.url);
        mark('downloadMs', t);
        t = Date.now();
        const reg = await registerPdf({
          userId: SYSTEM_OWNER,
          bytes,
          fileName: wanted.kind,
          sourceUrl: wanted.url,
          symbol: sym,
          companyName: ipo.companyName,
        });
        mark('readPdfMs', t);
        doc = reg.document;
        // Same file already registered under another URL/symbol: point it at this IPO.
        if (doc.symbol !== sym || doc.sourceUrl !== wanted.url) {
          await getDb()
            .update(schema.drhpDocumentsTable)
            .set({ symbol: sym, sourceUrl: wanted.url, fileName: wanted.kind, companyName: ipo.companyName, updatedAt: new Date() })
            .where(eq(schema.drhpDocumentsTable.id, doc.id));
          doc = (await getDocument(doc.id))!;
        }
        break;
      } catch (err) {
        const rawMessage = err instanceof Error ? err.message : String(err);
        const errorMessage =
          !(err instanceof BadRequestError) && isLastingFailure(rawMessage)
            ? `Transient network error: ${rawMessage}`
            : rawMessage;
        await recordUnusableDocument(sym, wanted, errorMessage);
        if (!(err instanceof BadRequestError)) throw err; // network trouble: retry on a later run
      }
    }
    if (!doc) return getIpoDrhpStatus(sym);

    if (doc.status !== 'READY') {
      const t = Date.now();
      // No embedding wait here: analysis runs on full-text search at once; embeddings are added by
      // later background runs (topUpEmbeddings) to sharpen semantic search for Q&A.
      await indexDocument(doc.id, { embedBudget: 0 });
      mark('indexMs', t);
    }

    const existing = (await analysesFor([doc.id]))[0];
    if (opts.force || !existing || existing.status !== 'READY') {
      const t = Date.now();
      await runAndStoreAnalysis(doc.id, { timings });
      mark('analysisMs', t);
    }
    timings.totalMs = Date.now() - t0;
    console.log(`[drhp] ${sym} timings`, JSON.stringify(timings));
    return getIpoDrhpStatus(sym);
  })().finally(() => inflight.delete(sym));
  inflight.set(sym, job);
  return job;
}

async function recordUnusableDocument(symbol: string, doc: { url: string; kind: DocKind }, error: string): Promise<void> {
  const existing = (await docsFor(symbol)).find((d) => d.sourceUrl === doc.url);
  const values = { status: 'FAILED', error: error.slice(0, 1000), updatedAt: new Date() };
  if (existing) {
    await getDb().update(schema.drhpDocumentsTable).set(values).where(eq(schema.drhpDocumentsTable.id, existing.id));
    return;
  }
  await getDb().insert(schema.drhpDocumentsTable).values({
    id: `drhp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    userId: SYSTEM_OWNER,
    symbol,
    sourceUrl: doc.url,
    fileName: doc.kind,
    // Placeholder hash (no file was stored); keeps the dedupe index meaningful.
    sha256: crypto.createHash('sha256').update(`unusable:${doc.url}`).digest('hex'),
    ...values,
  });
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
    if (!offerDocumentsFor(r).length) return false;
    if (r.status === 'Upcoming') return Boolean(r.openDate);
    if (r.status === 'Listed') return (r.listingDate ?? '') >= monthAgo;
    return true;
  });
  if (!eligible.length) return [];

  const docRows = await getDb()
    .select({
      id: schema.drhpDocumentsTable.id,
      symbol: schema.drhpDocumentsTable.symbol,
      sourceUrl: schema.drhpDocumentsTable.sourceUrl,
      status: schema.drhpDocumentsTable.status,
      error: schema.drhpDocumentsTable.error,
      fileName: schema.drhpDocumentsTable.fileName,
      updatedAt: schema.drhpDocumentsTable.updatedAt,
    })
    .from(schema.drhpDocumentsTable)
    .where(and(eq(schema.drhpDocumentsTable.userId, SYSTEM_OWNER), inArray(schema.drhpDocumentsTable.symbol, eligible.map((r) => r.symbol))))
    .orderBy(desc(schema.drhpDocumentsTable.createdAt));
  const allAnalyses = await analysesFor(docRows.map((d) => d.id));
  const ready = new Set(allAnalyses.filter((a) => a.status === 'READY').map((a) => a.documentId));
  const latestAnalysisByDoc = new Map<string, (typeof allAnalyses)[number]>();
  for (const a of allAnalyses) {
    if (!latestAnalysisByDoc.has(a.documentId)) latestAnalysisByDoc.set(a.documentId, a);
  }

  const queued: Array<{ ipo: IpoRecord; failedAt: number | null }> = [];
  for (const r of eligible) {
    const docsOfIpo = docRows.filter((d) => d.symbol === r.symbol);
    // effectiveOfferDocument already excludes URLs that failed for a lasting reason while keeping transient errors retryable.
    const eff = effectiveOfferDocument(r, docsOfIpo);
    if (!eff) continue;
    if (docsOfIpo.some((d) => d.sourceUrl === eff.url && ready.has(d.id))) continue;
    if (coveringDocument(eff, docsOfIpo, (id) => ready.has(id))) continue;

    const matchingDoc = docsOfIpo.find((d) => d.sourceUrl === eff.url);
    const matchingAnalysis = matchingDoc ? latestAnalysisByDoc.get(matchingDoc.id) : undefined;
    const failedAt =
      matchingDoc?.status === 'FAILED'
        ? matchingDoc.updatedAt.getTime()
        : matchingAnalysis?.status === 'FAILED'
          ? matchingAnalysis.updatedAt.getTime()
          : null;
    queued.push({ ipo: r, failedAt });
  }

  // Try never-failed IPOs before retrying transient failures, and round-robin failures oldest-first
  // so one repeatedly failing IPO cannot starve lower-priority healthy candidates.
  return queued
    .sort((a, b) => {
      const aFailed = a.failedAt !== null ? 1 : 0;
      const bFailed = b.failedAt !== null ? 1 : 0;
      if (aFailed !== bFailed) return aFailed - bFailed;
      if (a.failedAt !== null && b.failedAt !== null && a.failedAt !== b.failedAt) {
        return a.failedAt - b.failedAt;
      }
      return (
        priority(a.ipo, today) - priority(b.ipo, today) ||
        String(a.ipo.openDate ?? '').localeCompare(String(b.ipo.openDate ?? ''))
      );
    })
    .map((x) => x.ipo);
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

  const target = Math.max(1, opts.max ?? 1);
  const maxAttempts = target + 2;
  let succeeded = 0;
  let attempts = 0;
  for (const ipo of candidates) {
    if (succeeded >= target || attempts >= maxAttempts) break;
    if (analysedToday >= dailyLimit) {
      report.stoppedReason = `Daily limit of ${dailyLimit} analyses reached.`;
      break;
    }
    attempts++;
    try {
      const status = await analyse(ipo.symbol);
      report.processed.push({ symbol: ipo.symbol, state: status.state });
      analysedToday = await analysesStartedToday(opts.now);
      if (status.state === 'READY') succeeded++;
    } catch (err) {
      report.processed.push({ symbol: ipo.symbol, state: 'FAILED', error: (err as Error).message.slice(0, 300) });
      analysedToday = await analysesStartedToday(opts.now);
      if (err instanceof AiQuotaError) {
        report.stoppedReason = 'Gemini quota exhausted; will retry on the next run.';
        break;
      }
    }
  }
  report.analysedToday = analysedToday;
  return report;
}
