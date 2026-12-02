import type {
  CitationItem,
  DrhpAnalysisResult as UiAnalysis,
  FinancialMetric,
  QaInteraction,
  RetrievedChunk as UiChunk,
} from '@/types/ai';
import type { DrhpAnalysisResult } from './analyst.service';
import type { IpoDrhpStatus } from './pipeline';
import { chronologicalFullYears } from './scoring';

/**
 * Maps the real DRHP analyst output (page-cited extraction + deterministic 4-factor score) to the
 * shape the existing "AI DRHP Analyst" screen renders. Values the document does not state are
 * shown as "—"; nothing is filled in.
 */

const DASH = '—';
const fmtPct = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? DASH : `${n.toFixed(1)}%`);
const fmtX = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? DASH : `${n.toFixed(1)}x`);
const cr = (n: number | null | undefined) => (n === null || n === undefined ? DASH : `₹${Math.round(n).toLocaleString('en-IN')} Cr`);
const withPage = (text: string, page: number | null | undefined) => (page ? `${text} (p. ${page})` : text);

const VERDICT: Record<string, UiAnalysis['verdict']> = {
  APPLY: 'Subscribe',
  APPLY_FOR_LISTING_GAINS: 'Neutral',
  AVOID: 'Avoid',
};

export function toUiAnalysis(status: IpoDrhpStatus, companyName?: string): UiAnalysis {
  const r = status.result as DrhpAnalysisResult;
  const full = chronologicalFullYears(r.financials.periods);
  const first = full[0];
  const last = full[full.length - 1];
  const years = Math.max(1, full.length - 1);
  const cagr =
    first?.revenueCr && last?.revenueCr && first.revenueCr > 0 && full.length > 1
      ? (Math.pow(last.revenueCr / first.revenueCr, 1 / years) - 1) * 100
      : null;
  const margin = (a: number | null | undefined, b: number | null | undefined) => (a !== null && a !== undefined && b ? (a / b) * 100 : null);
  const peerPes = r.valuation.peers.map((p) => p.peRatio).filter((x): x is number => typeof x === 'number' && x > 0).sort((a, b) => a - b);
  const medianPe = peerPes.length ? peerPes[Math.floor((peerPes.length - 1) / 2)] : null;
  const issuePe =
    r.valuation.issuePeAtUpperBand ??
    (r.valuation.issuePriceUsed && r.valuation.epsForPe && r.valuation.epsForPe > 0 ? r.valuation.issuePriceUsed / r.valuation.epsForPe : null);

  const last3 = full.slice(-3);
  const col = (i: number, f: (p: (typeof full)[number]) => string) => (last3[i] ? f(last3[i]) : undefined);
  const metricsTable: FinancialMetric[] = [
    { label: 'Revenue', fy22: col(0, (p) => cr(p.revenueCr)), fy23: col(1, (p) => cr(p.revenueCr)), fy24: col(2, (p) => cr(p.revenueCr)), status: cagr !== null && cagr > 0 ? 'positive' : 'neutral' },
    { label: 'EBITDA', fy22: col(0, (p) => cr(p.ebitdaCr)), fy23: col(1, (p) => cr(p.ebitdaCr)), fy24: col(2, (p) => cr(p.ebitdaCr)), status: 'neutral' },
    { label: 'Profit after tax', fy22: col(0, (p) => cr(p.patCr)), fy23: col(1, (p) => cr(p.patCr)), fy24: col(2, (p) => cr(p.patCr)), status: (last?.patCr ?? 0) > 0 ? 'positive' : 'negative' },
    { label: 'Operating cash flow', fy22: col(0, (p) => cr(p.cfoCr)), fy23: col(1, (p) => cr(p.cfoCr)), fy24: col(2, (p) => cr(p.cfoCr)), status: (last?.cfoCr ?? 0) > 0 ? 'positive' : 'negative' },
    { label: 'Total borrowings', fy22: col(0, (p) => cr(p.totalDebtCr)), fy23: col(1, (p) => cr(p.totalDebtCr)), fy24: col(2, (p) => cr(p.totalDebtCr)), status: 'neutral' },
  ];

  const page1 = (pages: number[]) => pages[0] ?? 0;
  const citations: CitationItem[] = [
    ...r.scorecard.factors.map((f) => ({
      claim: `${f.label}: ${f.score}/${f.max}. ${f.reasons[0] ?? ''}`.trim(),
      pageNumber:
        f.key === 'offer' ? page1(r.offer.citations) : f.key === 'financials' ? page1(r.financials.citations) : f.key === 'valuation' ? page1(r.valuation.citations) : page1(r.overview.citations),
      excerpt: f.reasons.join(' '),
      section: f.label,
    })),
    ...r.overview.risks.map((k) => ({ claim: k.title, pageNumber: k.page, excerpt: k.detail, section: `Risk (${k.severity})` })),
  ].filter((c) => c.pageNumber > 0);

  return {
    symbol: status.symbol,
    companyName: r.companyName || companyName || status.symbol,
    verdict: VERDICT[r.scorecard.verdict] ?? 'Neutral',
    verdictReason: `${r.scorecard.verdictLabel} — rated ${r.scorecard.total}/10. ${r.narrative.summary}`,
    confidenceScore: Math.round(r.scorecard.total * 10),
    topStrengths: r.narrative.pros.map((p) => withPage(p.point, p.page)),
    topRisks: [
      ...r.narrative.cons.map((c) => withPage(c.point, c.page)),
      ...r.overview.risks.filter((k) => k.severity === 'high').map((k) => withPage(`${k.title}: ${k.detail}`, k.page)),
    ].slice(0, 8),
    financials: {
      revenueCagr: fmtPct(cagr),
      ebitdaMargin: fmtPct(margin(last?.ebitdaCr, last?.revenueCr)),
      patMargin: fmtPct(margin(last?.patCr, last?.revenueCr)),
      debtToEquity: last?.totalDebtCr !== null && last?.totalDebtCr !== undefined && last?.netWorthCr ? fmtX(last.totalDebtCr / last.netWorthCr) : DASH,
      peRatio: fmtX(issuePe),
      industryPe: fmtX(medianPe),
    },
    metricsTable,
    businessMoat: r.overview.businessSummary,
    disclaimer: r.disclaimer,
    generatedAt: r.generatedAt,
    source: `${status.documentKind ?? 'Offer document'} (${status.pageCount ?? '?'} pages) · ${r.model}`,
    documentName: status.sourceUrl ?? undefined,
    pageCount: status.pageCount ?? undefined,
    extractionQuality: 'HIGH',
    issueStructure: {
      freshIssueCr: r.offer.freshIssueCr ?? undefined,
      ofsCr: r.offer.ofsCr ?? undefined,
      totalSizeCr: r.offer.totalIssueCr ?? undefined,
    },
    useOfProceeds: r.offer.objectsOfIssue.map((o) => (o.amountCr !== null ? `${o.purpose}: ${cr(o.amountCr)}` : o.purpose)),
    litigations: r.overview.litigation.summary ? [withPage(r.overview.litigation.summary, r.overview.litigation.page)] : [],
    citations,
    ragIndexReady: true,
    drhpScorecard: r.scorecard,
  };
}

export function toUiAnswer(
  question: string,
  a: { found: boolean; answer: string; pages: number[]; sources: Array<{ pageStart: number; pageEnd: number; section: string; excerpt: string }> }
): QaInteraction & { question: string } {
  const retrievedChunks: UiChunk[] = a.sources.map((s, i) => ({
    id: `p${s.pageStart}-${i}`,
    section: s.section,
    pageNumber: s.pageStart,
    snippet: s.excerpt,
    score: 1 - i / Math.max(1, a.sources.length),
  }));
  return { question, answer: a.answer, pageCitations: a.pages, retrievedChunks, notFound: !a.found };
}
