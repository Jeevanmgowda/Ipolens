import type {
  CitationItem,
  DrhpAnalysisResult as UiAnalysis,
  DrhpSectionOverview,
  FinancialMetric,
  ForensicRiskCategory,
  QaInteraction,
  RetrievedChunk as UiChunk,
} from '@/types/ai';
import type { DrhpAnalysisResult } from './analyst.service';
import type { IpoDrhpStatus } from './pipeline';
import type { SectionOutlineEntry } from './document.service';
import { SECTION_LABELS, type DrhpSection } from './document-parsing';
import { chronologicalFullYears, corePat, oneOffPat } from './scoring';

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

type Level = 'LOW' | 'MEDIUM' | 'HIGH';
const LEVEL_RANK: Record<Level, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };
const maxLevel = (a: Level, b: Level): Level => (LEVEL_RANK[b] > LEVEL_RANK[a] ? b : a);
const levelOf = (s: 'high' | 'medium' | 'low' | 'unknown'): Level | null =>
  s === 'high' ? 'HIGH' : s === 'medium' ? 'MEDIUM' : s === 'low' ? 'LOW' : null;

const FACTOR_SECTION: Record<string, DrhpSection> = {
  offer: 'the_offer',
  financials: 'financial_statements',
  valuation: 'basis_for_offer_price',
  drhp: 'risk_factors',
};

/**
 * SEBI forensic matrix: one row per scored checkpoint (score scaled to 0-100, higher = safer),
 * plus the litigation and customer-concentration disclosures. Every row comes from the analysis.
 */
export function buildForensicMatrix(r: DrhpAnalysisResult): ForensicRiskCategory[] {
  const citationsFor: Record<string, number[]> = {
    offer: r.offer.citations,
    financials: r.financials.citations,
    valuation: r.valuation.citations,
    drhp: r.overview.citations,
  };
  const rows: ForensicRiskCategory[] = r.scorecard.factors.map((f) => {
    const score = Math.round((f.score / f.max) * 100);
    return {
      category: f.label,
      rating: score >= 70 ? 'LOW' : score >= 40 ? 'MEDIUM' : 'HIGH',
      score,
      detail: f.reasons.join(' ') || 'No reasons were recorded for this checkpoint.',
      citationPage: citationsFor[f.key]?.[0],
      section: SECTION_LABELS[FACTOR_SECTION[f.key] ?? 'other'],
    };
  });

  const lit = r.overview.litigation;
  if (lit.summary) {
    rows.push({
      category: 'Outstanding litigation',
      rating: lit.material ? 'HIGH' : 'LOW',
      detail: lit.summary,
      citationPage: lit.page ?? undefined,
      section: SECTION_LABELS.litigation,
    });
  }
  const conc = r.overview.customerConcentration;
  const concLevel = levelOf(conc.level);
  if (concLevel) {
    rows.push({
      category: 'Customer / supplier concentration',
      rating: concLevel,
      detail: conc.summary || `Concentration rated ${conc.level} in the offer document.`,
      citationPage: conc.page ?? undefined,
      section: SECTION_LABELS.our_business,
    });
  }
  return rows;
}

/**
 * DRHP chapter browser: the chapters detected in the indexed document (with real page spans),
 * each listing the analysis facts that were read from it.
 */
export function buildSections(r: DrhpAnalysisResult, outline: SectionOutlineEntry[]): DrhpSectionOverview[] {
  const entries = outline.filter((o) => o.section !== 'other');
  const hasFinancialStatements = entries.some((o) => o.section === 'financial_statements');

  return entries.map((o, i) => {
    const inRange = (p: number | null | undefined) => typeof p === 'number' && p >= o.pageStart && p <= o.pageEnd;
    const findings: string[] = [];
    let rating: Level = 'LOW';
    let summary = '';

    switch (o.section) {
      case 'the_offer': {
        summary = r.offer.notes;
        if (r.offer.freshIssueCr !== null) findings.push(`Fresh issue: ${cr(r.offer.freshIssueCr)}`);
        if (r.offer.ofsCr !== null) findings.push(`Offer for sale: ${cr(r.offer.ofsCr)}`);
        if (r.offer.totalIssueCr !== null) findings.push(`Total issue: ${cr(r.offer.totalIssueCr)}`);
        break;
      }
      case 'capital_structure':
      case 'management': {
        const holders = r.offer.sellingShareholders.filter((s) => o.section === 'capital_structure' || s.type === 'promoter' || s.type === 'promoter_group');
        if (holders.length) summary = `${holders.length} selling shareholder${holders.length === 1 ? '' : 's'} named in the offer.`;
        findings.push(...holders.slice(0, 4).map((s) => `${s.name} (${s.type.replace('_', ' ')}): ${s.detail}`));
        break;
      }
      case 'objects_of_offer': {
        if (r.offer.objectsOfIssue.length) summary = 'Planned use of the net proceeds.';
        findings.push(...r.offer.objectsOfIssue.map((x) => (x.amountCr !== null ? `${x.purpose}: ${cr(x.amountCr)}` : x.purpose)));
        break;
      }
      case 'basis_for_offer_price': {
        summary = r.valuation.notes;
        if (r.valuation.issuePeAtUpperBand !== null) findings.push(`Issue P/E at upper band: ${fmtX(r.valuation.issuePeAtUpperBand)}`);
        if (r.valuation.epsForPe !== null) findings.push(`Basic EPS used for P/E: ₹${r.valuation.epsForPe}`);
        findings.push(...r.valuation.peers.slice(0, 4).map((p) => `Peer ${p.name}: P/E ${fmtX(p.peRatio)}`));
        break;
      }
      case 'financial_statements':
      case 'mdna': {
        if (o.section === 'mdna' && hasFinancialStatements) break;
        summary = r.financials.notes;
        findings.push(
          ...r.financials.periods.map(
            (p) => `${p.label}: revenue ${cr(p.revenueCr)}, PAT ${cr(p.patCr)}, operating cash flow ${cr(p.cfoCr)}`
          )
        );
        if (r.financials.periods.some((p) => (p.patCr ?? 0) < 0 || (p.cfoCr ?? 0) < 0)) rating = maxLevel(rating, 'MEDIUM');
        break;
      }
      case 'our_business': {
        summary = r.overview.businessSummary;
        const conc = r.overview.customerConcentration;
        const lvl = levelOf(conc.level);
        if (lvl && conc.summary) {
          findings.push(withPage(`Concentration (${conc.level}): ${conc.summary}`, conc.page));
          rating = maxLevel(rating, lvl);
        }
        break;
      }
      case 'litigation': {
        const lit = r.overview.litigation;
        summary = lit.summary;
        if (lit.summary) rating = maxLevel(rating, lit.material ? 'HIGH' : 'LOW');
        break;
      }
      default:
        break;
    }

    // Facts cited from a page inside this chapter.
    for (const k of r.overview.risks) {
      if (!inRange(k.page)) continue;
      findings.push(withPage(`Risk (${k.severity}): ${k.title}`, k.page));
      rating = maxLevel(rating, levelOf(k.severity) ?? 'LOW');
    }
    for (const g of r.overview.growthDrivers) if (inRange(g.page)) findings.push(withPage(`Growth: ${g.title}`, g.page));
    for (const p of r.narrative.pros) if (inRange(p.page)) findings.push(withPage(`Strength: ${p.point}`, p.page));
    for (const c of r.narrative.cons) {
      if (!inRange(c.page)) continue;
      findings.push(withPage(`Concern: ${c.point}`, c.page));
      rating = maxLevel(rating, 'MEDIUM');
    }
    if (o.section === 'risk_factors' && !summary) {
      const n = r.overview.risks.filter((k) => inRange(k.page)).length;
      if (n) summary = `${n} significant risk${n === 1 ? '' : 's'} extracted from this chapter.`;
    }

    const unique = [...new Set(findings)].slice(0, 6);
    return {
      id: `${o.section}-${o.pageStart}`,
      title: SECTION_LABELS[o.section] ?? o.section,
      chapterNumber: i + 1,
      pageRange: o.pageStart === o.pageEnd ? `Page ${o.pageStart}` : `Pages ${o.pageStart}–${o.pageEnd}`,
      summary:
        summary ||
        `${o.chunks} passage${o.chunks === 1 ? '' : 's'} indexed for search; no checklist facts were extracted from this chapter.`,
      keyFindings: unique,
      riskRating: rating,
    };
  });
}

export function toUiAnalysis(status: IpoDrhpStatus, companyName?: string, outline: SectionOutlineEntry[] = []): UiAnalysis {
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
        f.key === 'offer' ? page1(r.offer.citations) : f.key === 'financials' ? page1(r.financials.citations) : f.key === 'valuation' ? page1(r.valuation.citations) : page1(r.overview.citations), // 'drhp' factor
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
      patMargin:
        last && oneOffPat(last) !== 0
          ? `${fmtPct(margin(last.patCr, last.revenueCr))} (${fmtPct(margin(corePat(last), last.revenueCr))} excl. one-off items)`
          : fmtPct(margin(last?.patCr, last?.revenueCr)),
      debtToEquity: last?.totalDebtCr !== null && last?.totalDebtCr !== undefined && last?.netWorthCr ? fmtX(last.totalDebtCr / last.netWorthCr) : DASH,
      peRatio: (() => {
        // The scored P/E is restated on underlying profit when one-off items moved the EPS.
        const scored = r.scorecard.factors.find((f) => f.key === 'valuation')?.metrics.issuePe;
        return typeof scored === 'number' && issuePe !== null && Math.abs(scored - issuePe) > 0.5
          ? `${fmtX(issuePe)} (${fmtX(scored)} excl. one-off items)`
          : fmtX(issuePe);
      })(),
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
    sections: buildSections(r, outline),
    forensicRiskMatrix: buildForensicMatrix(r),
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
