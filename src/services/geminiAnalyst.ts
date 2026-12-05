import { DrhpAnalysisResult, AnalystVerdict, LiveIpoTelemetry, RetrievedChunk } from '@/types/ai';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { MAX_PROMPT_DOCUMENT_CHARS, UNTRUSTED_DATA_RULE, wrapUntrusted } from '@/lib/security/promptSafety';
import { drhpRagService } from '@/lib/services/drhp-rag.service';
import { env as drhpEnv } from '@/lib/services/drhp/config';
import { findMarketMetadata, resolveIpoLifecycleStatus, getRegistrarInfo } from './nseIpoService';
import { LISTED_IPOS_REGISTRY } from './listedIpoService';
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

const withTimeout = <T>(promise: Promise<T>, ms: number = 7000): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`API request timed out after ${ms}ms`)), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
};

function geminiKey(): string | undefined {
  const rawKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  return rawKey && !rawKey.includes('your_') && !rawKey.includes('YOUR_') && rawKey.length > 10 ? rawKey : undefined;
}

/**
 * Builds real-time live telemetry snapshot for an IPO from registry / exchange feed
 */
export function buildLiveTelemetry(symbol: string, companyName?: string): LiveIpoTelemetry | undefined {
  const meta = findMarketMetadata(symbol) || (companyName ? findMarketMetadata(companyName) : undefined);
  if (!meta) {
    const cleanSym = symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const cleanName = (companyName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const listed = LISTED_IPOS_REGISTRY.find(
      (l) =>
        l.symbol.toUpperCase().replace(/[^A-Z0-9]/g, '') === cleanSym ||
        (cleanName && l.companyName.toLowerCase().replace(/[^a-z0-9]/g, '').includes(cleanName))
    );
    if (listed) {
      const reg = getRegistrarInfo(listed.symbol, listed.companyName);
      const issuePrice = listed.issuePrice || 100;
      const listingPrice = listed.listingPrice || issuePrice;
      const listingGainPct = issuePrice > 0 ? Number((((listingPrice - issuePrice) / issuePrice) * 100).toFixed(1)) : 0;
      return {
        status: 'Listed',
        priceBand: `₹${issuePrice}`,
        issueSizeCr: 0,
        lotSize: 1,
        minInvestment: issuePrice,
        subscriptionTotal: undefined,
        gmpEstimate: Math.max(0, listingPrice - issuePrice),
        expectedListingGainPct: listingGainPct,
        registrarName: listed.allotmentRegistrar || reg.name,
        registrarUrl: reg.url,
        issueDates: listed.listingDate ? `Listed: ${listed.listingDate}` : undefined,
        listingDate: listed.listingDate,
        series: listed.series || 'EQ',
        currentPrice: listed.currentPrice || listingPrice,
        listingPrice,
        issuePrice,
        dayChange: listed.dayChange,
        dayChangePercent: listed.dayChangePercent,
        tradedVolume: listed.volume || listed.tradedVolume,
      };
    }
    return undefined;
  }

  const resolvedStatus = resolveIpoLifecycleStatus(meta.openDate, meta.closeDate, false, meta.listingDate);

  return {
    status: resolvedStatus,
    priceBand: meta.priceBand,
    issueSizeCr: meta.issueSizeCr || 0,
    lotSize: meta.lotSize,
    minInvestment: meta.minInvestment || 0,
    subscriptionTotal: meta.currentSubscription,
    subscriptionRetail: meta.retailSubscription,
    subscriptionNii: meta.niiSubscription,
    subscriptionQib: meta.qibSubscription,
    gmpEstimate: meta.gmp,
    expectedListingGainPct: meta.gmpPercent,
    registrarName: meta.registrar,
    registrarUrl: meta.registrarUrl,
    issueDates: meta.openDate && meta.closeDate ? `${meta.openDate} – ${meta.closeDate}` : undefined,
    openDate: meta.openDate,
    closeDate: meta.closeDate,
    listingDate: meta.listingDate,
    allotmentDate: meta.allotmentDate,
    series: meta.series,
    currentPrice: meta.currentPrice,
    listingPrice: meta.listingPrice,
    issuePrice: meta.priceHigh || meta.priceLow,
    dayChange: meta.dayChange,
    dayChangePercent: meta.dayChangePercent,
    tradedVolume: meta.volume,
  };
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
  userId?: string
): Promise<DrhpAnalysisResult> {
  const sym = (symbol || '').trim().toUpperCase();
  const meta = findMarketMetadata(sym) || (companyName ? findMarketMetadata(companyName) : undefined);
  const resolvedSymbol = meta ? meta.symbol : sym;
  const resolvedName = companyName || meta?.companyName || resolvedSymbol;

  if (!customDrhpText || customDrhpText.trim().length <= MIN_DOCUMENT_CHARS) {
    throw new DrhpDocumentRequiredError(resolvedSymbol);
  }

  let liveTelemetry = buildLiveTelemetry(resolvedSymbol, resolvedName);
  if (!liveTelemetry) {
    try {
      const allRadarIpos = await IpoService.getAllIpos();
      const match = allRadarIpos.find((item) => {
        const cleanA = item.symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
        const cleanB = sym.replace(/[^A-Z0-9]/g, '');
        return cleanA === cleanB || item.companyName.toLowerCase().includes(resolvedName.toLowerCase());
      });
      if (match) {
        liveTelemetry = {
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
    } catch {
      // Live IPO Radar lookup fallback
    }
  }

  // User-supplied text is indexed into the caller's private slot only; it never replaces
  // the shared document other users see (audit H3).
  const ragKey = userId
    ? drhpRagService.indexUserDocument(resolvedSymbol, userId, customDrhpText, `${resolvedSymbol}_Prospectus`, resolvedName)
    : resolvedSymbol;
  if (!userId) {
    drhpRagService.indexDocument(ragKey, customDrhpText, `${resolvedSymbol}_Prospectus`, resolvedName);
  }

  const apiKey = geminiKey();
  if (apiKey) {
    try {
      const ai = new GoogleGenAI({ apiKey });
      const prompt = `You are the IPOLENS IPO prospectus analysis assistant (educational use, not investment advice).
Evaluate the primary market offering for Indian IPO "${resolvedName}" (ticker: ${resolvedSymbol}).
${UNTRUSTED_DATA_RULE}
Use only facts stated in the document. For any financial figure the document does not state, answer exactly "${NOT_FOUND}".
Here is the Draft Red Herring Prospectus (DRHP) text:
${wrapUntrusted('untrusted_document', customDrhpText, MAX_PROMPT_DOCUMENT_CHARS)}

Produce a structured research summary strictly conforming to the requested schema.`;

      const response = await withTimeout(
        ai.models.generateContent({
          model: drhpEnv().GEMINI_FAST_MODEL,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'OBJECT',
              properties: {
                verdict: { type: 'STRING', enum: ['Subscribe', 'Avoid', 'Neutral'] },
                verdictReason: { type: 'STRING', description: '2-3 sentence executive rationale grounded in the DRHP' },
                confidenceScore: { type: 'NUMBER', description: 'Score between 0 and 100' },
                topStrengths: { type: 'ARRAY', items: { type: 'STRING' } },
                topRisks: { type: 'ARRAY', items: { type: 'STRING' } },
                financials: {
                  type: 'OBJECT',
                  properties: {
                    revenueCagr: { type: 'STRING' },
                    ebitdaMargin: { type: 'STRING' },
                    patMargin: { type: 'STRING' },
                    debtToEquity: { type: 'STRING' },
                    peRatio: { type: 'STRING' },
                    industryPe: { type: 'STRING' },
                  },
                  required: ['revenueCagr', 'ebitdaMargin', 'patMargin', 'debtToEquity', 'peRatio', 'industryPe'],
                },
                businessMoat: { type: 'STRING' },
              },
              required: ['verdict', 'verdictReason', 'confidenceScore', 'topStrengths', 'topRisks', 'financials', 'businessMoat'],
            },
          },
        }),
        20_000
      );

      // Model output is untrusted too: accept it only if it matches the schema exactly.
      const validated = GeminiVerdictSchema.safeParse(JSON.parse(response.text || '{}'));
      if (validated.success) {
        const res = formatAnalysisResult(resolvedSymbol, resolvedName, validated.data, `Google Gemini (${drhpEnv().GEMINI_FAST_MODEL})`, ragKey);
        res.liveTelemetry = liveTelemetry;
        res.sections = drhpRagService.getDrhpSections(ragKey);
        res.forensicRiskMatrix = drhpRagService.getForensicRiskMatrix(ragKey);
        res.ragIndexReady = true;
        return res;
      }
      console.warn('[GeminiAnalyst] Gemini response did not match the schema; using text extraction.');
    } catch (e) {
      console.warn('[GeminiAnalyst] Gemini unavailable, using text extraction:', (e as Error)?.message || 'offline');
    }
  }

  const res = extractFromCustomDrhpText(resolvedSymbol, resolvedName, customDrhpText, ragKey);
  res.liveTelemetry = liveTelemetry;
  res.sections = drhpRagService.getDrhpSections(ragKey);
  res.forensicRiskMatrix = drhpRagService.getForensicRiskMatrix(ragKey);
  res.ragIndexReady = true;
  return res;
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
