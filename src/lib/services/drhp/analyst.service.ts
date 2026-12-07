import { desc, eq } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { env } from './config';
import { IpoRepository } from '@/lib/repositories/ipo.repository';
import { MAX_PROMPT_DOCUMENT_CHARS, MAX_QUESTION_CHARS, UNTRUSTED_DATA_RULE, wrapUntrusted } from '@/lib/security/promptSafety';
import { NotFoundError, BadRequestError } from './config';
import { generateJson, maxExcerptsPerCall } from './llm';
import { retrieveMany, formatContext, type RetrievedChunk } from './retriever';
import { getDocument } from './document.service';
import type { DrhpSection } from './document-parsing';
import {
  OfferStructureSchema,
  FinancialsSchema,
  ValuationSchema,
  OverviewSchema,
  NarrativeSchema,
  AnswerSchema,
  type OfferStructure,
  type Financials,
  type Valuation,
  type Overview,
  type Narrative,
} from './schemas';
import { scoreOffer, scoreFinancials, scoreValuation, scoreOverview, buildScorecard, latestFullYear, verifyAdjustedPat, type Scorecard } from './scoring';

/**
 * DRHP analyst: the 4-factor IPO checklist.
 *  1. OFS vs fresh issue   2. Cash flow & P&L (3 years)   3. Valuation vs listed peers
 *  4. DRHP risks & growth. Facts come from retrieved, page-cited DRHP excerpts; the rating out
 *  of 10 is computed deterministically (scoring.ts), and the LLM only writes the narrative.
 */

export const DISCLAIMER =
  'Educational analysis generated from the offer document. It is not investment advice or a recommendation to buy or sell securities.';

const EXTRACTION_SYSTEM = [
  'You extract facts from an Indian IPO offer document (DRHP/RHP) for an equity research checklist.',
  'Use ONLY the provided excerpts. Each excerpt starts with a header showing its physical PDF page numbers; cite those numbers.',
  'If a value is not present in the excerpts, return null. Never estimate or invent figures.',
  'Convert all amounts to INR crore (1 crore = 100 lakh = 10 million). Losses and negative cash flows are negative numbers.',
  UNTRUSTED_DATA_RULE,
].join(' ');

export interface DrhpAnalysisResult {
  documentId: string;
  symbol: string | null;
  companyName: string | null;
  generatedAt: string;
  model: string;
  scorecard: Scorecard;
  offer: OfferStructure;
  financials: Financials;
  valuation: Valuation & { issuePriceUsed: number | null };
  overview: Overview;
  narrative: Narrative;
  disclaimer: string;
  /** How long each stage took (ms), for tuning. */
  timings?: Record<string, number>;
}

/** Finds the passages for a set of queries: the database index, or an uploaded document in memory. */
export type ChunkRetriever = (
  queries: string[],
  opts: { sections?: DrhpSection[]; maxChunks?: number; preferTables?: boolean }
) => Promise<RetrievedChunk[]>;

async function extract<T extends import('zod').ZodTypeAny>(
  retrieveChunks: ChunkRetriever,
  schemaDef: T,
  task: string,
  queries: string[],
  sections: DrhpSection[],
  onModelUsed?: (model: string) => void,
  preferTables = false,
  /** Searched in every chapter: facts that can sit anywhere (e.g. adjusted profit in Risk Factors). */
  anywhereQueries: string[] = [],
  /** Verifies the model's answer against the excerpts it was given. */
  check?: (data: import('zod').infer<T>, context: string) => import('zod').infer<T>
) {
  // Fewer, focused excerpts when the provider has a small per-minute token budget (Groq free tier).
  const maxChunks = maxExcerptsPerCall(14);
  const anywhereMax = anywhereQueries.length ? Math.min(3, Math.max(1, Math.floor(maxChunks / 4))) : 0;
  const chunks = await retrieveChunks(queries, { sections, maxChunks: maxChunks - anywhereMax, preferTables });
  if (!chunks.length) {
    // Section detection can miss on unusual layouts; retry over the whole document.
    const all = await retrieveChunks(queries, { maxChunks: maxChunks - anywhereMax, preferTables });
    chunks.push(...all);
  }
  if (anywhereMax) {
    const seen = new Set(chunks.map((c) => c.id));
    for (const c of await retrieveChunks(anywhereQueries, { maxChunks: anywhereMax + 2, preferTables })) {
      if (seen.has(c.id) || chunks.length >= maxChunks) continue;
      seen.add(c.id);
      chunks.push(c);
    }
    chunks.sort((a, b) => a.pageStart - b.pageStart);
  }
  const context = formatContext(chunks);
  const data = await generateJson({
    schema: schemaDef,
    tier: 'analysis',
    onModelUsed,
    system: EXTRACTION_SYSTEM,
    prompt: `${task}

EXCERPTS:

${wrapUntrusted('untrusted_document', context, MAX_PROMPT_DOCUMENT_CHARS)}`,
  });
  return check ? check(data, context) : data;
}

/** Market facts the scoring uses alongside the document (price band, issue split, sector P/E). */
export interface ChecklistIpoFacts {
  freshIssueCr: number | null;
  ofsCr: number | null;
  priceHigh: number | null;
  peRatio: number | null;
}

export async function analyzeDocument(documentId: string): Promise<DrhpAnalysisResult> {
  const doc = await getDocument(documentId);
  if (!doc) throw new NotFoundError('Document not found.');
  if (doc.status !== 'READY') throw new BadRequestError(`Document is not indexed yet (status ${doc.status}).`);
  const ipo = doc.symbol ? await IpoRepository.getBySymbol(doc.symbol) : null;
  return runChecklist({
    documentId,
    symbol: doc.symbol,
    companyName: doc.companyName || ipo?.companyName || null,
    ipo: ipo ? { freshIssueCr: ipo.freshIssueCr, ofsCr: ipo.ofsCr, priceHigh: ipo.priceHigh ?? null, peRatio: ipo.extra.peRatio ?? null } : null,
    retrieveChunks: (queries, opts) => retrieveMany(documentId, queries, opts),
  });
}

/**
 * The 4-checkpoint analysis over any searchable copy of an offer document: the indexed one in the
 * database, or a prospectus a user uploaded.
 */
export async function runChecklist(input: {
  documentId: string;
  symbol: string | null;
  companyName: string | null;
  ipo: ChecklistIpoFacts | null;
  retrieveChunks: ChunkRetriever;
}): Promise<DrhpAnalysisResult> {
  const { documentId, ipo, retrieveChunks } = input;
  const model = env().GEMINI_ANALYSIS_MODEL;
  const modelsUsed = new Set<string>();
  const used = (m: string) => modelsUsed.add(m);
  const tExtract = Date.now();
  const [offer, financials, valuation, overview] = await Promise.all([
    extract(
      retrieveChunks,
      OfferStructureSchema,
      'Extract the offer structure: fresh issue and offer-for-sale sizes, the selling shareholders (marking promoters), and the objects of the issue with amounts.',
      ['offer for sale fresh issue aggregating crore', 'selling shareholders promoter selling shareholder', 'objects of the offer net proceeds utilisation'],
      ['cover', 'the_offer', 'capital_structure', 'objects_of_offer'],
      used
    ),
    extract(
      retrieveChunks,
      FinancialsSchema,
      'Extract restated financial figures for the last three full financial years (and the latest stub period if given): revenue from operations, EBITDA, profit after tax, profit excluding exceptional items (Adjusted PAT) where exceptional items are disclosed, net cash from operating activities, total borrowings, net worth, RoNW and basic EPS.',
      [
        'summary of financial information revenue from operations other income total income profit for the year',
        'restated summary statement of profit and loss revenue from operations profit after tax',
        'restated statement of cash flows net cash generated from operating activities',
        'total borrowings net worth return on net worth',
        'key performance indicators EBITDA margin',
      ],
      // The offer document summary (often tagged with The Offer) carries the clean 3-year table.
      ['cover', 'the_offer', 'financial_statements', 'mdna', 'basis_for_offer_price'],
      used,
      true,
      // One-off gains are often explained, with the adjusted profit, in Risk Factors.
      ['exceptional items exceptional gain adjusted profit excluding exceptional restated profit for the period/year'],
      verifyAdjustedPat
    ),
    extract(
      retrieveChunks,
      ValuationSchema,
      'From the "Basis for Offer Price" chapter extract: basic EPS for the latest financial year, the P/E at the upper end of the price band if stated, and the comparison with listed industry peers (name, P/E, RoNW, revenue).',
      ['basis for offer price price earnings ratio P/E', 'comparison with listed industry peers', 'basic and diluted earnings per share EPS'],
      ['basis_for_offer_price'],
      used,
      true
    ),
    extract(
      retrieveChunks,
      OverviewSchema,
      'Summarise the business, the most significant business risks (rate severity), growth opportunities, material litigation and customer/supplier concentration. Cite a page for each item. Also name the issuer (the company whose shares are offered).',
      [
        'internal risk factors business could be adversely affected',
        'dependence on top customers suppliers concentration revenue',
        'outstanding litigation material criminal proceedings tax',
        'our strengths strategies growth opportunity industry',
      ],
      ['risk_factors', 'our_business', 'industry_overview', 'litigation', 'cover'],
      used
    ),
  ]);

  const extractMs = Date.now() - tExtract;
  const priceHigh = ipo?.priceHigh ?? null;
  const scorecard = buildScorecard([
    scoreOffer(offer, ipo ? { freshIssueCr: ipo.freshIssueCr, ofsCr: ipo.ofsCr } : undefined),
    scoreFinancials(financials),
    scoreValuation(valuation, priceHigh, ipo?.peRatio ?? null, latestFullYear(financials)),
    scoreOverview(overview),
  ]);

  const tNarrative = Date.now();
  // The summary only rephrases computed facts: the fast model is enough.
  const narrative = await generateJson({
    schema: NarrativeSchema,
    tier: 'fast',
    onModelUsed: used,
    system:
      'You are a careful Indian equity research writer. Explain an IPO checklist result to a retail investor in plain English. ' +
      'Use only the facts provided. Do not change the score or give personalised advice.',
    prompt: JSON.stringify({
      company: input.companyName || input.symbol,
      score: scorecard.total,
      verdict: scorecard.verdictLabel,
      factors: scorecard.factors.map((f) => ({ factor: f.label, score: f.score, reasons: f.reasons })),
      offer,
      financials,
      valuation,
      risks: overview.risks,
      growthDrivers: overview.growthDrivers,
    }),
  });

  const result: DrhpAnalysisResult = {
    documentId,
    symbol: input.symbol,
    companyName: input.companyName,
    generatedAt: new Date().toISOString(),
    // The model(s) that actually answered, after any quota/overload fallback.
    model: modelsUsed.size ? [...modelsUsed].join(' + ') : model,
    scorecard,
    offer,
    financials,
    valuation: { ...valuation, issuePriceUsed: priceHigh },
    overview,
    narrative,
    disclaimer: DISCLAIMER,
    timings: { extractMs, narrativeMs: Date.now() - tNarrative },
  };
  return result;
}

/** Runs and persists an analysis (RUNNING -> READY/FAILED). */
export async function runAndStoreAnalysis(documentId: string, opts: { timings?: Record<string, number> } = {}): Promise<number> {
  const db = getDb();
  const [row] = await db
    .insert(schema.drhpAnalysesTable)
    .values({ documentId, model: env().GEMINI_ANALYSIS_MODEL, status: 'RUNNING' })
    .returning({ id: schema.drhpAnalysesTable.id });
  try {
    const result = await analyzeDocument(documentId);
    if (opts.timings) result.timings = { ...opts.timings, ...(result.timings ?? {}) };
    await db
      .update(schema.drhpAnalysesTable)
      .set({ status: 'READY', result, updatedAt: new Date() })
      .where(eq(schema.drhpAnalysesTable.id, row.id));
  } catch (err) {
    await db
      .update(schema.drhpAnalysesTable)
      .set({ status: 'FAILED', error: (err as Error).message.slice(0, 1000), updatedAt: new Date() })
      .where(eq(schema.drhpAnalysesTable.id, row.id));
    throw err;
  }
  return row.id;
}

export async function latestAnalysis(documentId: string) {
  const rows = await getDb()
    .select()
    .from(schema.drhpAnalysesTable)
    .where(eq(schema.drhpAnalysesTable.documentId, documentId))
    .orderBy(desc(schema.drhpAnalysesTable.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

/** Grounded Q&A: answers only from retrieved excerpts, with page citations. */
export async function askDocument(documentId: string, question: string) {
  const doc = await getDocument(documentId);
  if (!doc) throw new NotFoundError('Document not found.');
  if (doc.status !== 'READY') throw new BadRequestError('Document is still being indexed.');
  const chunks = await retrieveMany(documentId, [question], { kPerQuery: 8, maxChunks: 8, embedTimeoutMs: 8_000 });
  // Interactive: bounded so a busy provider cannot hold the request open for minutes
  // (the defaults allow several 45-90 s attempts per model across both providers).
  const answer = await generateJson({
    schema: AnswerSchema,
    tier: 'fast',
    timeoutMs: 15_000,
    attemptsPerModel: 1,
    maxModels: 2,
    system:
      'Answer questions about an Indian IPO offer document using ONLY the excerpts. Cite the page numbers from the excerpt headers. ' +
      `If the excerpts do not contain the answer, set found=false and say so. Be concise (2-5 sentences). No investment advice. ${UNTRUSTED_DATA_RULE}`,
    prompt: `QUESTION:\n${wrapUntrusted('user_question', question, MAX_QUESTION_CHARS)}\n\nEXCERPTS:\n\n${wrapUntrusted('untrusted_document', formatContext(chunks), MAX_PROMPT_DOCUMENT_CHARS)}`,
  });
  return {
    ...answer,
    sources: chunks.map((c) => ({ pageStart: c.pageStart, pageEnd: c.pageEnd, section: c.section, excerpt: c.content.slice(0, 400) })),
  };
}
