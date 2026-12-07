import { DrhpAnalysisResult, AnalystVerdict, LiveIpoTelemetry, RetrievedChunk } from '@/types/ai';
import { z } from 'zod';
import { MAX_PROMPT_DOCUMENT_CHARS, UNTRUSTED_DATA_RULE, wrapUntrusted } from '@/lib/security/promptSafety';
import { drhpRagService } from '@/lib/services/drhp-rag.service';
import { generateJson } from '@/lib/services/drhp/llm';
import { groqAvailable } from '@/lib/services/drhp/groq';
import { normalizeCompanyName } from '@/lib/utils/ipoDeduplication';
import { runChecklist, type ChecklistIpoFacts, type DrhpAnalysisResult as ChecklistResult } from '@/lib/services/drhp/analyst.service';
import { indexUploadedDocument } from '@/lib/services/drhp/uploadChecklist';
import { toUiAnalysis } from '@/lib/services/drhp/legacyView';
import { buildScorecard, latestFullYear, scoreFinancials, scoreOffer, scoreOverview, scoreValuation } from '@/lib/services/drhp/scoring';
import type { DocKind } from '@/lib/services/drhp/pipeline';
import { IpoRepository } from '@/lib/repositories/ipo.repository';
import { isDatabaseConfigured } from '@/db';
import type { LiveMarketIpoItem } from '@/types/liveMarket';
import { resolveIpoLifecycleStatus } from './nseIpoService';
import { IpoService } from './ipoService';

/**
 * Legacy DRHP analyst, used when no database is configured or when the user supplies the
 * prospectus text themselves. It only ever analyses real document text: without a document
 * it raises DrhpDocumentRequiredError instead of producing a template "analysis".
 */
export class DrhpDocumentRequiredError extends Error {
  constructor(symbol: string) {
    super(`No RHP or DRHP is available for ${symbol}. Upload or paste the prospectus to analyse it.`);
    this.name = 'DrhpDocumentRequiredError';
  }
}

const MIN_DOCUMENT_CHARS = 30;
const NOT_FOUND = 'Not found in document';

const DISCLAIMER =
  'DISCLAIMER: This analysis is generated for educational and informational purposes only. IPOLENS is not a SEBI-registered investment advisor. Investments in securities are subject to market risks. Please read the Draft Red Herring Prospectus (DRHP) thoroughly before making any investment decisions.';

const GeminiVerdictSchema = z.object({
  /** The issuer as the document names it (the company whose shares are offered). */
  issuerName: z.string().max(200),
  verdict: z.enum(['Subscribe', 'Avoid', 'Neutral']),
  verdictReason: z.string().min(1).max(1200),
  confidenceScore: z.number().min(0).max(100),
  topStrengths: z.array(z.string().max(400)).max(10),
  topRisks: z.array(z.string().max(400)).max(10),
  financials: z.object({
    revenueCagr: z.string().max(40),
    ebitdaMargin: z.string().max(40),
    patMargin: z.string().max(40),
    debtToEquity: z.string().max(40),
    peRatio: z.string().max(40),
    industryPe: z.string().max(40),
  }),
  businessMoat: z.string().max(1200),
});
type GeminiVerdict = z.infer<typeof GeminiVerdictSchema>;

function geminiKey(): string | undefined {
  const rawKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  return rawKey && !rawKey.includes('your_') && !rawKey.includes('YOUR_') && rawKey.length > 10 ? rawKey : undefined;
}

/**
 * Analyses a prospectus the caller supplied (pasted text or an uploaded file). Uses Gemini when
 * configured; otherwise returns only what can be read from the text itself. Figures that are not
 * in the document are reported as "Not found in document", never estimated.
 */
export async function analyzeDrhpFiling(
  symbol: string,
  companyName?: string,
  customDrhpText?: string,
  userId?: string,
  opts: { identifyIssuer?: boolean; pageCount?: number | null } = {}
): Promise<DrhpAnalysisResult> {
  if (!customDrhpText || customDrhpText.trim().length <= MIN_DOCUMENT_CHARS) {
    throw new DrhpDocumentRequiredError((symbol || '').trim().toUpperCase());
  }

  // Market figures come only from the live IPO feed (database or exchange), never a static registry.
  let allRadarIpos: LiveMarketIpoItem[] = [];
  try {
    allRadarIpos = await IpoService.getAllIpos();
  } catch {
    // Live IPO Radar lookup unavailable: the analysis still runs on the document alone.
  }

  // An uploaded file says which company it is about; the IPO picked earlier on the page may be a
  // different one. Read the issuer from the cover and match it by name.
  let resolvedSymbol = (symbol || '').trim().toUpperCase();
  let resolvedName = companyName || resolvedSymbol;
  let match = opts.identifyIssuer ? undefined : findRadarIpo(allRadarIpos, resolvedSymbol, resolvedName);
  if (opts.identifyIssuer) {
    const coverName = issuerFromCover(customDrhpText);
    if (coverName) {
      resolvedName = coverName;
      match = findRadarIpo(allRadarIpos, '', coverName);
    }
    if (match) {
      resolvedSymbol = match.symbol.toUpperCase();
      resolvedName = match.companyName;
    }
  }
  let liveTelemetry = match ? toTelemetry(match) : undefined;

  // User-supplied text is indexed into the caller's private slot only; it never replaces
  // the shared document other users see (audit H3).
  const ragKey = userId
    ? drhpRagService.indexUserDocument(resolvedSymbol, userId, customDrhpText, `${resolvedSymbol}_Prospectus`, resolvedName)
    : resolvedSymbol;
  if (!userId) {
    drhpRagService.indexDocument(ragKey, customDrhpText, `${resolvedSymbol}_Prospectus`, resolvedName);
  }

  // The AI read the issuer's name: use it when the cover did not already identify a listed IPO.
  const adoptIssuer = (issuerName: string | null | undefined) => {
    const name = (issuerName ?? '').trim();
    if (name.length <= 3) return;
    const aiMatch = findRadarIpo(allRadarIpos, '', name);
    if (aiMatch) {
      const newSymbol = aiMatch.symbol.toUpperCase();
      if (userId && newSymbol !== resolvedSymbol) {
        // Follow-up questions look the upload up by symbol: index it under the issuer's one too.
        drhpRagService.indexUserDocument(newSymbol, userId, customDrhpText, `${newSymbol}_Prospectus`, aiMatch.companyName);
      }
      resolvedSymbol = newSymbol;
      resolvedName = aiMatch.companyName;
      match = aiMatch;
      liveTelemetry = toTelemetry(aiMatch);
    } else if (!match) {
      resolvedName = name;
    }
  };

  if (geminiKey() || groqAvailable()) {
    // The same 4-checkpoint analysis as an IPO's published RHP/DRHP: OFS vs fresh issue, 3-year
    // P&L and cash flow, valuation vs listed peers, risks and growth, scored by fixed rules.
    try {
      const index = indexUploadedDocument(customDrhpText, opts.pageCount);
      const facts = await checklistFactsFor(resolvedSymbol, match);
      const checklist = await runChecklist({
        documentId: `upload:${ragKey}`,
        symbol: resolvedSymbol,
        companyName: resolvedName,
        ipo: facts,
        retrieveChunks: index.retrieveChunks,
      });
      if (opts.identifyIssuer) {
        const before = resolvedSymbol;
        adoptIssuer(checklist.overview.issuerName);
        if (resolvedSymbol !== before) {
          // Scored without this IPO's price band and issue split: score again with them.
          const facts2 = await checklistFactsFor(resolvedSymbol, match);
          if (facts2) {
            checklist.scorecard = rescoreWith(checklist, facts2);
            checklist.valuation.issuePriceUsed = facts2.priceHigh;
          }
        }
      }
      checklist.symbol = resolvedSymbol;
      checklist.companyName = resolvedName;
      const pageCount = opts.pageCount ?? index.outline.reduce((m, o) => Math.max(m, o.pageEnd), 0);
      const res = toUiAnalysis(
        {
          symbol: resolvedSymbol,
          state: 'READY',
          documentId: null,
          documentKind: offerDocumentKind(customDrhpText),
          sourceUrl: null,
          pageCount,
          analysisId: null,
          analysedAt: checklist.generatedAt,
          error: null,
          result: checklist,
          stage: null,
        },
        resolvedName,
        index.outline
      );
      res.liveTelemetry = liveTelemetry;
      res.ragIndexReady = true;
      return res;
    } catch (e) {
      console.warn('[GeminiAnalyst] checklist analysis failed, using a single AI verdict:', (e as Error)?.message || 'offline');
    }
  }

  if (geminiKey() || groqAvailable()) {
    try {
      const excerpts = buildAnalysisExcerpts(ragKey, customDrhpText);
      let modelUsed = '';
      const parsed = await generateJson({
        schema: GeminiVerdictSchema,
        tier: 'analysis',
        // The shared default chain (as the main DRHP pipeline uses): it starts with the low-latency
        // model; starting from the larger one stalled to the timeout before falling back.
        timeoutMs: 60_000,
        attemptsPerModel: 2,
        onModelUsed: (m) => (modelUsed = m),
        system: `You are the IPOLENS IPO prospectus analysis assistant (educational use, not investment advice).
${UNTRUSTED_DATA_RULE}
Use only facts stated in the excerpts. A ratio may be computed from figures the excerpts state (for example revenue CAGR from two years' revenue, or debt to equity from total borrowings and net worth); then add " (computed)" after it. For any financial figure that is neither stated nor computable from stated figures, answer exactly "${NOT_FOUND}".
Strengths and risks must be specific to this company (figures, segments, customers, litigation), not generic disclaimers or definitions.
confidenceScore (0-100) is how well the excerpts support your verdict, not the expected return.`,
        prompt: `Evaluate the primary market offering ${
          opts.identifyIssuer ? 'described in' : `of "${resolvedName}" (ticker: ${resolvedSymbol}) from`
        } these excerpts of its offer document (RHP/DRHP). Each excerpt starts with its page number and section. Set issuerName to the company whose shares are offered, exactly as the document names it.

${wrapUntrusted('untrusted_document', excerpts, MAX_PROMPT_DOCUMENT_CHARS)}

Give: verdict (Subscribe / Avoid / Neutral), a 2-3 sentence rationale grounded in the excerpts, confidenceScore, up to 3 company-specific strengths and up to 3 company-specific risks, the financial figures, and the business moat.`,
      });
      if (opts.identifyIssuer) adoptIssuer(parsed.issuerName);
      const res = formatAnalysisResult(resolvedSymbol, resolvedName, parsed, modelUsed ? `AI analysis (${modelUsed})` : 'AI analysis', ragKey);
      res.liveTelemetry = liveTelemetry;
      res.sections = drhpRagService.getDrhpSections(ragKey);
      res.forensicRiskMatrix = drhpRagService.getForensicRiskMatrix(ragKey);
      res.ragIndexReady = true;
      return res;
    } catch (e) {
      console.warn('[GeminiAnalyst] AI analysis failed, using text extraction:', (e as Error)?.message || 'offline');
    }
  }

  const res = extractFromCustomDrhpText(resolvedSymbol, resolvedName, customDrhpText, ragKey);
  res.liveTelemetry = liveTelemetry;
  res.sections = drhpRagService.getDrhpSections(ragKey);
  res.forensicRiskMatrix = drhpRagService.getForensicRiskMatrix(ragKey);
  res.ragIndexReady = true;
  return res;
}

/** RHP or DRHP, from the document's own title. */
function offerDocumentKind(text: string): DocKind | null {
  const head = text.slice(0, 8_000);
  if (/draft\s+red\s+herring\s+prospectus/i.test(head)) return 'DRHP';
  if (/red\s+herring\s+prospectus/i.test(head)) return 'RHP';
  return null;
}

/** Price band, issue split and sector P/E for scoring, from the IPO database (else the live feed). */
async function checklistFactsFor(symbol: string, match: LiveMarketIpoItem | undefined): Promise<ChecklistIpoFacts | null> {
  if (isDatabaseConfigured() && symbol) {
    try {
      const ipo = await IpoRepository.getBySymbol(symbol);
      if (ipo) return { freshIssueCr: ipo.freshIssueCr, ofsCr: ipo.ofsCr, priceHigh: ipo.priceHigh ?? null, peRatio: ipo.extra.peRatio ?? null };
    } catch {
      // Database unreachable: fall back to the live feed below.
    }
  }
  if (!match) return null;
  return { freshIssueCr: null, ofsCr: null, priceHigh: match.priceHigh ?? null, peRatio: null };
}

/** The scorecard again with the identified IPO's market facts (the extracted facts are unchanged). */
function rescoreWith(r: ChecklistResult, facts: ChecklistIpoFacts) {
  return buildScorecard([
    scoreOffer(r.offer, { freshIssueCr: facts.freshIssueCr, ofsCr: facts.ofsCr }),
    scoreFinancials(r.financials),
    scoreValuation(r.valuation, facts.priceHigh, facts.peRatio, latestFullYear(r.financials)),
    scoreOverview(r.overview),
  ]);
}

/** The issuer's name from the cover page of an offer document ("JIO PLATFORMS LIMITED"), if found. */
export function issuerFromCover(text: string): string | null {
  const head = text.slice(0, 6_000);
  const m = head.match(/\b([A-Z][A-Z0-9&.'()\- ]{2,80}?\s(?:LIMITED|LTD\.?))(?![A-Za-z])/);
  if (!m) return null;
  const name = m[1].replace(/\s+/g, ' ').trim();
  // Title case for display: "JIO PLATFORMS LIMITED" -> "Jio Platforms Limited".
  return name.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

/** The live IPO this document belongs to: by symbol when one was chosen, else by company name. */
function findRadarIpo(items: LiveMarketIpoItem[], symbol: string, name: string): LiveMarketIpoItem | undefined {
  const sym = symbol.replace(/[^A-Z0-9]/gi, '').toUpperCase();
  if (sym) {
    const bySymbol = items.find((i) => i.symbol.replace(/[^A-Z0-9]/gi, '').toUpperCase() === sym);
    if (bySymbol) return bySymbol;
  }
  const wanted = normalizeCompanyName(name);
  if (wanted.length < 3) return undefined;
  return (
    items.find((i) => normalizeCompanyName(i.companyName) === wanted) ??
    items.find((i) => {
      const n = normalizeCompanyName(i.companyName);
      return n.length >= 6 && wanted.length >= 6 && (n.includes(wanted) || wanted.includes(n));
    })
  );
}

function toTelemetry(match: LiveMarketIpoItem): LiveIpoTelemetry {
  return {
    status: match.status || resolveIpoLifecycleStatus(match.openDate, match.closeDate, false, match.listingDate),
    priceBand: match.priceBand || (match.priceLow && match.priceHigh ? `₹${match.priceLow} – ₹${match.priceHigh}` : 'TBD'),
    issueSizeCr: match.issueSizeCr || 0,
    lotSize: match.lotSize || 0,
    minInvestment: match.minInvestment || 0,
    subscriptionTotal: match.currentSubscription,
    subscriptionRetail: match.retailSubscription,
    subscriptionNii: match.niiSubscription,
    subscriptionQib: match.qibSubscription,
    gmpEstimate: match.gmp,
    expectedListingGainPct: match.gmpPercent,
    registrarName: match.registrar,
    registrarUrl: match.registrarUrl,
    issueDates: match.openDate && match.closeDate ? `${match.openDate} – ${match.closeDate}` : undefined,
    openDate: match.openDate,
    closeDate: match.closeDate,
    listingDate: match.listingDate,
    allotmentDate: match.allotmentDate,
    series: match.series,
    currentPrice: match.currentPrice,
    listingPrice: match.listingPrice,
    dayChange: match.dayChange,
    dayChangePercent: match.dayChangePercent,
    tradedVolume: match.volume,
  };
}

/**
 * The parts of a long offer document the verdict depends on. Sending only the start of an RHP
 * gives the model the cover, the glossary and boilerplate warnings; instead the passages most
 * relevant to each topic are retrieved from the whole document, ordered by page.
 */
const ANALYSIS_TOPICS = [
  'objects of the issue use of proceeds fresh issue offer for sale',
  'summary of financial information restated consolidated revenue from operations total income profit for the year',
  'key performance indicators EBITDA margin PAT margin return on net worth RoNW RoCE',
  'revenue from operations total income growth fiscal financial performance',
  'earnings per share basic diluted net asset value per share',
  'total borrowings debt equity ratio indebtedness net worth',
  'competitive strengths our strengths market position',
  'business overview products services customers segments',
  'basis for offer price earnings per share P/E ratio peer comparison industry',
  'risk factors internal risks dependence concentration',
  'outstanding litigation material legal proceedings promoters',
  'promoter shareholding pre-offer post-offer selling shareholders',
];
const MAX_EXCERPT_CHARS = 29_000;

export function buildAnalysisExcerpts(ragKey: string, fullText: string): string {
  const perTopic = ANALYSIS_TOPICS.map((topic) => drhpRagService.retrieveChunks(ragKey, topic, 3));
  const seen = new Set<string>();
  const picked: { page: number; section: string; block: string }[] = [];
  // The opening lines name the company and the issue.
  const opening = `[Opening of the document]
${fullText.slice(0, 2_000)}

`;
  let used = opening.length;
  // Best passage of every topic first, then the second best, so no topic is crowded out.
  for (let rank = 0; rank < 3; rank++) {
    for (const chunks of perTopic) {
      const c = chunks[rank];
      if (!c || seen.has(c.id)) continue;
      const block = `[Page ${c.pageNumber} | ${c.section}]
${c.snippet}

`;
      if (used + block.length > MAX_EXCERPT_CHARS) continue;
      seen.add(c.id);
      used += block.length;
      picked.push({ page: c.pageNumber, section: c.section, block });
    }
  }
  picked.sort((a, b) => a.page - b.page);
  return opening + picked.map((p) => p.block).join('');
}

function formatAnalysisResult(symbol: string, companyName: string, parsed: GeminiVerdict, source: string, ragKey: string): DrhpAnalysisResult {
  const f = parsed.financials;
  return {
    symbol,
    companyName,
    verdict: parsed.verdict as AnalystVerdict,
    verdictReason: parsed.verdictReason,
    confidenceScore: Math.min(98, Math.max(0, Math.round(parsed.confidenceScore))),
    topStrengths: parsed.topStrengths.slice(0, 3),
    topRisks: parsed.topRisks.slice(0, 3),
    financials: f,
    metricsTable: [
      { label: '3-Year Revenue CAGR', fy24: f.revenueCagr, status: 'neutral' },
      { label: 'EBITDA Margin', fy24: f.ebitdaMargin, status: 'neutral' },
      { label: 'Debt to Equity', fy24: f.debtToEquity, status: 'neutral' },
      { label: 'P/E vs Industry', fy24: `${f.peRatio} vs ${f.industryPe}`, status: 'neutral' },
    ],
    businessMoat: parsed.businessMoat,
    disclaimer: DISCLAIMER,
    generatedAt: new Date().toISOString(),
    source,
    citations: drhpRagService.getGroundedCitations(ragKey, 3),
  };
}

/** First "<label> ... <number>%" style figure in the text, or NOT_FOUND. */
function findFigure(text: string, labels: RegExp, unit: '%' | 'x' | 'ratio'): string {
  const value = unit === '%' ? '(-?\\d{1,3}(?:\\.\\d{1,2})?)\\s?%' : unit === 'x' ? '(\\d{1,3}(?:\\.\\d{1,2})?)\\s?x\\b' : '(\\d{1,2}(?:\\.\\d{1,2})?)';
  const re = new RegExp(`(?:${labels.source})[^.\\n]{0,80}?${value}`, 'i');
  const m = text.match(re);
  if (!m) return NOT_FOUND;
  return unit === '%' ? `${m[1]}%` : unit === 'x' ? `${m[1]}x` : m[1];
}

/** Offline fallback: sentences and figures quoted from the document itself; no verdict is guessed. */
function extractFromCustomDrhpText(symbol: string, companyName: string, text: string, ragKey: string): DrhpAnalysisResult {
  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((l) => l.trim().replace(/^[-\d.*•]+\s*/, ''))
    .filter((l) => l.length > 15 && l.length < 400);

  const strengths = sentences.filter((l) => /strength|leader|growth|grew|margin|moat|advantage|order book|zero (bank )?debt/i.test(l)).slice(0, 3);
  const risks = sentences.filter((l) => /risk|litigation|concentration|dependen|negative|loss|regulatory/i.test(l)).slice(0, 3);

  const financials = {
    revenueCagr: findFigure(text, /revenue|cagr|turnover/, '%'),
    ebitdaMargin: findFigure(text, /ebitda/, '%'),
    patMargin: findFigure(text, /\bpat\b|net profit margin|profit after tax/, '%'),
    debtToEquity: /zero (bank )?debt|debt[- ]free/i.test(text) ? '0 (debt-free per document)' : findFigure(text, /debt[- ]to[- ]equity|d\/e/, 'ratio'),
    peRatio: findFigure(text, /p\/e|price[- ]to[- ]earnings|pe ratio/, 'x'),
    industryPe: findFigure(text, /industry (?:average )?p\/?e|peer (?:average )?p\/?e/, 'x'),
  };

  return {
    symbol,
    companyName,
    verdict: 'Neutral',
    verdictReason:
      'AI analysis is unavailable right now, so no verdict is given. The points below are quoted from the document you supplied.',
    confidenceScore: 0,
    topStrengths: strengths,
    topRisks: risks,
    financials,
    metricsTable: [
      { label: 'Revenue Growth', fy24: financials.revenueCagr, status: 'neutral' },
      { label: 'EBITDA Margin', fy24: financials.ebitdaMargin, status: 'neutral' },
      { label: 'Debt to Equity', fy24: financials.debtToEquity, status: 'neutral' },
    ],
    businessMoat: 'Not assessed (AI analysis unavailable).',
    disclaimer: DISCLAIMER,
    generatedAt: new Date().toISOString(),
    source: 'Text extraction from the supplied document (AI unavailable)',
    documentName: `${symbol}_Prospectus`,
    pageCount: Math.max(1, Math.ceil(text.length / 1500)),
    extractionQuality: text.length > 500 ? 'HIGH' : 'MEDIUM',
    citations: drhpRagService.getGroundedCitations(ragKey, 3),
  };
}

/**
 * Question & Answer grounded strictly in an indexed prospectus (the caller's upload or a
 * server-side ingestion). Answers "not found" when no document is indexed.
 */
export async function answerDrhpQuestion(
  symbol: string,
  question: string,
  drhpText?: string,
  userId?: string
): Promise<{
  question: string;
  answer: string;
  pageCitations: number[];
  retrievedChunks?: RetrievedChunk[];
  notFound: boolean;
}> {
  const sym = (symbol || '').trim().toUpperCase();
  const ragResult = await drhpRagService.queryRag(sym, question, drhpText, userId);

  return {
    question: ragResult.question,
    answer: ragResult.answer,
    pageCitations: ragResult.pageCitations,
    retrievedChunks: ragResult.retrievedChunks,
    notFound: ragResult.notFound || false,
  };
}
