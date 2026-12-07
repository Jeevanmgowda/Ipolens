import type { OfferStructure, Financials, Valuation, Overview } from './schemas';

/**
 * Deterministic, auditable scoring for the 4-factor checklist. The LLM extracts facts; this
 * code turns them into a 0-10 rating. Each factor is worth 2.5 points and explains its marks.
 */

export interface FactorScore {
  key: 'offer' | 'financials' | 'valuation' | 'drhp';
  label: string;
  score: number;
  max: 2.5;
  reasons: string[];
  metrics: Record<string, number | string | null>;
}

export interface Scorecard {
  factors: FactorScore[];
  total: number;
  verdict: 'APPLY' | 'APPLY_FOR_LISTING_GAINS' | 'AVOID';
  verdictLabel: string;
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const clamp = (n: number) => Math.max(0, Math.min(2.5, round(n)));

export function scoreOffer(o: OfferStructure, fallback?: { freshIssueCr: number | null; ofsCr: number | null }): FactorScore {
  const fresh = o.freshIssueCr ?? fallback?.freshIssueCr ?? null;
  const ofs = o.ofsCr ?? fallback?.ofsCr ?? null;
  const reasons: string[] = [];
  if (fresh === null && ofs === null) {
    return { key: 'offer', label: 'OFS vs fresh issue', score: 1, max: 2.5, reasons: ['Issue split not found in the document.'], metrics: { ofsSharePct: null } };
  }
  const total = (fresh ?? 0) + (ofs ?? 0);
  const share = total > 0 ? (ofs ?? 0) / total : 0;
  let score = share <= 0.25 ? 2.5 : share <= 0.5 ? 1.75 : share <= 0.75 ? 1 : 0.5;
  reasons.push(
    share === 0
      ? 'Entirely a fresh issue: all proceeds go to the company.'
      : `${round(share * 100, 1)}% of the issue is an offer for sale (money to existing shareholders).`
  );
  if (share > 0.5) reasons.push('Majority OFS: existing investors are cashing out, which has historically weighed on listings.');
  const promoterSelling = o.sellingShareholders.some((s) => s.type === 'promoter' || s.type === 'promoter_group');
  if (promoterSelling && share > 0.25) {
    score -= 0.25;
    reasons.push('Promoters are among the sellers.');
  }
  const debtRepay = o.objectsOfIssue.find((x) => /repay|prepay|debt|borrowing/i.test(x.purpose));
  if (debtRepay) reasons.push(`Part of the fresh issue repays debt (${debtRepay.amountCr ?? '?'} Cr).`);
  return {
    key: 'offer',
    label: 'OFS vs fresh issue',
    score: clamp(score),
    max: 2.5,
    reasons,
    metrics: { freshIssueCr: fresh, ofsCr: ofs, ofsSharePct: round(share * 100, 1) },
  };
}

/** Sort key for a period label such as "FY2025", "FY 2024-25", "Fiscal 2023", "March 31, 2025". */
function periodSortKey(label: string): number | null {
  const range = label.match(/(20\d{2})\s*[-/–]\s*(\d{2,4})\b/);
  if (range) {
    const end = range[2].length === 2 ? Number(range[1].slice(0, 2) + range[2]) : Number(range[2]);
    if (end > Number(range[1]) && end - Number(range[1]) <= 1) return end;
  }
  const years = [...label.matchAll(/(?:19|20)\d{2}/g)].map((m) => Number(m[0]));
  if (years.length) return Math.max(...years);
  const short = label.match(/\bFY\s*'?(\d{2})\b/i);
  return short ? 2000 + Number(short[1]) : null;
}

/**
 * Full financial years, oldest first. The model may list periods newest-first (as prospectus
 * tables do), so they are ordered by the year in the label; unknown labels keep their order.
 */
export function chronologicalFullYears<T extends { label: string; isFullYear: boolean }>(periods: T[]): T[] {
  const full = periods.filter((p) => p.isFullYear);
  const keyed = full.map((p, i) => ({ p, i, k: periodSortKey(p.label) }));
  if (keyed.some((x) => x.k === null)) return full;
  return keyed.sort((a, b) => a.k! - b.k! || a.i - b.i).map((x) => x.p);
}

/**
 * Profit after tax without exceptional (one-off) items, e.g. a gain on a deemed disposal of
 * investments, so a single windfall does not read as a profitable business. Analyses stored
 * before this was extracted have no adjusted figure and are taken as reported.
 */
export function corePat(y: { patCr: number | null; adjustedPatCr?: number | null }): number | null {
  return y.adjustedPatCr ?? y.patCr;
}

/** How much one-off items added to reported profit (negative when they lowered it). */
export function oneOffPat(y: { patCr: number | null; adjustedPatCr?: number | null }): number {
  return y.patCr !== null && y.adjustedPatCr !== null && y.adjustedPatCr !== undefined ? round(y.patCr - y.adjustedPatCr, 2) : 0;
}

/** Every number written in the text (commas and brackets removed). */
function numbersIn(text: string): number[] {
  return (text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => Number(n.replace(/,/g, ''))).filter((n) => Number.isFinite(n) && n > 0);
}

/** Whether an amount in crore is written in the text, in crore, million, lakh or rupees. */
export function mentionsAmountCr(text: string, amountCr: number, numbers = numbersIn(text)): boolean {
  const v = Math.abs(amountCr);
  if (!v) return false;
  return [1, 10, 100, 1e7].some((unit) => {
    const target = v * unit;
    return numbers.some((n) => Math.abs(n - target) <= Math.max(0.02, target * 0.0005));
  });
}

/**
 * Keeps an adjusted (ex-exceptional) PAT only when the document backs it: the adjusted figure and
 * the exceptional items are both written in the excerpts, and reported minus adjusted PAT matches
 * the exceptional items (net of tax at most 40%). This rejects a peer's figure read from the wrong
 * column of a comparison table, and fixes the sign: it comes from the arithmetic, not the model.
 */
export function verifyAdjustedPat(f: Financials, context: string): Financials {
  const numbers = numbersIn(context);
  return {
    ...f,
    periods: f.periods.map((p) => {
      const adj = p.adjustedPatCr ?? null;
      const ex = p.exceptionalItemsCr ?? null;
      if (adj === null || p.patCr === null) return { ...p, adjustedPatCr: null };
      const diff = Math.abs(p.patCr - adj);
      const backed =
        ex !== null &&
        ex !== 0 &&
        diff >= Math.abs(ex) * 0.6 &&
        diff <= Math.abs(ex) * 1.02 &&
        mentionsAmountCr(context, adj, numbers) &&
        mentionsAmountCr(context, ex, numbers);
      return backed ? p : { ...p, adjustedPatCr: null };
    }),
  };
}

/** The latest full financial year, for adjusting the issue P/E by its exceptional items. */
export function latestFullYear(f: Financials): Financials['periods'][number] | undefined {
  return chronologicalFullYears(f.periods).at(-1);
}

export function scoreFinancials(f: Financials): FactorScore {
  const years = chronologicalFullYears(f.periods).slice(-3);
  const reasons: string[] = [];
  if (years.length < 2) {
    return { key: 'financials', label: 'Cash flow and P&L', score: 0.75, max: 2.5, reasons: ['Fewer than two full years of restated financials were found.'], metrics: {} };
  }
  const first = years[0];
  const last = years[years.length - 1];
  let score = 0;

  const lastPat = corePat(last);
  const firstPat = corePat(first);
  const oneOff = oneOffPat(last);
  if (oneOff !== 0 && last.patCr !== null) {
    reasons.push(
      `Reported PAT ₹${last.patCr} Cr in ${last.label} ${oneOff > 0 ? 'includes a one-off gain' : 'is after a one-off loss'} of ₹${round(Math.abs(oneOff), 2)} Cr; ` +
        `underlying PAT is ₹${lastPat} Cr, which is what is scored.`
    );
  }
  if (lastPat !== null && lastPat > 0) {
    score += 0.75;
    reasons.push(`Profitable in ${last.label} (${oneOff ? 'underlying ' : ''}PAT ₹${lastPat} Cr).`);
  } else reasons.push(`Loss-making${oneOff ? ' before exceptional items' : ''} or PAT unavailable in ${last.label}.`);

  if (firstPat !== null && lastPat !== null && lastPat > firstPat) {
    score += 0.5;
    reasons.push(`PAT improved from ₹${firstPat} Cr (${first.label}).`);
  }

  let cagr: number | null = null;
  if (first.revenueCr && last.revenueCr && first.revenueCr > 0) {
    cagr = (Math.pow(last.revenueCr / first.revenueCr, 1 / (years.length - 1)) - 1) * 100;
    if (cagr >= 15) score += 0.5;
    else if (cagr >= 5) score += 0.25;
    reasons.push(`Revenue CAGR ${round(cagr, 1)}% over ${years.length - 1} year(s).`);
    if (cagr >= 15 && (lastPat ?? 0) <= 0) reasons.push('Sales are growing but the business is not yet profitable.');
  }

  if (last.cfoCr !== null && last.cfoCr > 0) {
    score += 0.5;
    reasons.push(`Positive operating cash flow in ${last.label} (₹${last.cfoCr} Cr).`);
  } else if (last.cfoCr !== null) reasons.push(`Negative operating cash flow in ${last.label}.`);

  const sumPat = years.reduce((s, y) => s + (corePat(y) ?? 0), 0);
  const sumCfo = years.reduce((s, y) => s + (y.cfoCr ?? 0), 0);
  if (years.every((y) => y.cfoCr === null)) {
    reasons.push('Operating cash flow was not found in the document excerpts, so cash conversion could not be checked.');
  } else if (sumPat > 0 && sumCfo >= 0.7 * sumPat) {
    score += 0.25;
    reasons.push('Profits are backed by cash (cumulative CFO at least 70% of PAT).');
  } else if (sumPat > 0) reasons.push('Cash conversion is weak: operating cash flow lags reported profit.');

  const de = last.totalDebtCr !== null && last.netWorthCr ? last.totalDebtCr / last.netWorthCr : null;
  if (de !== null && de > 1.5) {
    score -= 0.25;
    reasons.push(`High leverage: debt/equity ${round(de, 2)}.`);
  }

  return {
    key: 'financials',
    label: 'Cash flow and P&L',
    score: clamp(score),
    max: 2.5,
    reasons,
    metrics: { revenueCagrPct: cagr !== null ? round(cagr, 1) : null, latestPatCr: last.patCr, latestCorePatCr: lastPat, latestCfoCr: last.cfoCr, debtToEquity: de !== null ? round(de, 2) : null },
  };
}

export function median(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

const MIN_PLAUSIBLE_PE = 3;
const MAX_PLAUSIBLE_PEER_PE = 200;
const MAX_PLAUSIBLE_ISSUE_PE = 300;

type Peer = Valuation['peers'][number];

/**
 * Peer P/Es that can be compared against. When the table's price and EPS are known, a P/E that
 * does not equal price / EPS (e.g. the EPS column read as the P/E) is replaced by the computed
 * one. P/Es under 3x or over 200x (near-zero earnings) are left out of the median.
 */
export function usablePeerPes(peers: Peer[]): { pes: number[]; notes: string[] } {
  const pes: number[] = [];
  const notes: string[] = [];
  for (const p of peers) {
    let pe = p.peRatio;
    const price = p.marketPrice ?? null;
    const eps = p.eps ?? null;
    if (price !== null && price > 0 && eps !== null && eps > 0) {
      const computed = price / eps;
      if (pe === null || Math.abs(pe / computed - 1) > 0.1) {
        if (pe !== null) notes.push(`${p.name}: P/E taken as ${round(computed, 1)}x (price ₹${price} / EPS ₹${eps}), not ${pe}x.`);
        pe = computed;
      }
    }
    if (pe === null || !Number.isFinite(pe)) continue;
    if (pe <= 0 || (eps !== null && eps <= 0)) {
      notes.push(`${p.name} is loss-making (P/E not meaningful) and is left out of the peer comparison.`);
      continue;
    }
    if (pe < MIN_PLAUSIBLE_PE || pe > MAX_PLAUSIBLE_PEER_PE) {
      notes.push(`${p.name}'s P/E of ${round(pe, 1)}x is left out of the peer comparison as an outlier.`);
      continue;
    }
    pes.push(pe);
  }
  return { pes, notes };
}

export function scoreValuation(
  v: Valuation,
  priceHigh: number | null,
  listedIssuePe: number | null,
  latest?: { label: string; patCr: number | null; adjustedPatCr?: number | null }
): FactorScore {
  const reasons: string[] = [];
  const fromDocument = v.issuePeAtUpperBand ?? (priceHigh && v.epsForPe && v.epsForPe > 0 ? priceHigh / v.epsForPe : null);
  let issuePe = fromDocument ?? listedIssuePe;
  // The document's EPS includes one-off items: a windfall makes the issue look cheap. Restate the
  // P/E on underlying profit (P/E scales with reported PAT / underlying PAT).
  const oneOff = latest ? oneOffPat(latest) : 0;
  const core = latest ? corePat(latest) : null;
  if (fromDocument !== null && oneOff !== 0 && latest?.patCr && latest.patCr > 0 && core !== null) {
    if (core <= 0) {
      reasons.push(`Profitable in ${latest.label} only because of a one-off gain of ₹${round(oneOff, 2)} Cr: the P/E of ${round(fromDocument, 1)}x is not meaningful.`);
      return { key: 'valuation', label: 'Valuation vs peers', score: 0.5, max: 2.5, reasons, metrics: { issuePe: null, peerMedianPe: null, premiumPct: null } };
    }
    issuePe = fromDocument * (latest.patCr / core);
    reasons.push(
      `The ${round(fromDocument, 1)}x P/E uses ${latest.label} earnings that include a one-off ${oneOff > 0 ? 'gain' : 'loss'} of ₹${round(Math.abs(oneOff), 2)} Cr; ` +
        `on underlying profit it is ${round(issuePe, 1)}x.`
    );
  }
  const peerCheck = usablePeerPes(v.peers);
  reasons.push(...peerCheck.notes);
  const peerMedian = median(peerCheck.pes);

  // An IPO priced under 3x or over 300x earnings is almost always a misread (e.g. the pre-bonus
  // column, or EPS in the wrong unit): do not score the valuation on it.
  if (issuePe !== null && (issuePe < MIN_PLAUSIBLE_PE || issuePe > MAX_PLAUSIBLE_ISSUE_PE)) {
    reasons.push(
      `The issue P/E read from the document (${round(issuePe, 1)}x) is implausible for an IPO, likely a misread figure (e.g. before a bonus issue), so the valuation is not scored on it.`
    );
    return {
      key: 'valuation',
      label: 'Valuation vs peers',
      score: 0.5,
      max: 2.5,
      reasons,
      metrics: { issuePe: null, peerMedianPe: peerMedian !== null ? round(peerMedian, 1) : null, premiumPct: null },
    };
  }
  const metrics = { issuePe: issuePe !== null ? round(issuePe, 1) : null, peerMedianPe: peerMedian !== null ? round(peerMedian, 1) : null, premiumPct: null as number | null };

  if (issuePe === null) {
    if (v.epsForPe !== null && v.epsForPe <= 0) reasons.push('Loss-making at the EPS level: P/E is not meaningful, so the price relies on future growth.');
    else reasons.push('Issue P/E could not be computed from the document.');
    return { key: 'valuation', label: 'Valuation vs peers', score: 0.5, max: 2.5, reasons, metrics };
  }
  if (peerMedian === null) {
    reasons.push(
      v.peers.length
        ? `Issue P/E ${round(issuePe, 1)}x, but none of the listed peers has a usable P/E to compare against.`
        : `Issue P/E ${round(issuePe, 1)}x, but no listed peer P/E was disclosed to compare against.`
    );
    return { key: 'valuation', label: 'Valuation vs peers', score: 1, max: 2.5, reasons, metrics };
  }
  const premium = (issuePe / peerMedian - 1) * 100;
  metrics.premiumPct = round(premium, 1);
  const score = premium <= -20 ? 2.5 : premium <= 0 ? 2 : premium <= 25 ? 1.25 : premium <= 50 ? 0.75 : 0.25;
  reasons.push(
    `Issue P/E ${round(issuePe, 1)}x vs peer median ${round(peerMedian, 1)}x (${premium >= 0 ? '+' : ''}${round(premium, 1)}%).`
  );
  reasons.push(
    premium <= 0
      ? 'Priced at or below peers, which leaves room for upside.'
      : premium > 50
      ? 'Priced well above peers: the issue is selling a growth story.'
      : 'Priced at a premium to peers.'
  );
  return { key: 'valuation', label: 'Valuation vs peers', score: clamp(score), max: 2.5, reasons, metrics };
}

export function scoreOverview(o: Overview): FactorScore {
  const high = o.risks.filter((r) => r.severity === 'high').length;
  const medium = o.risks.filter((r) => r.severity === 'medium').length;
  let score = 2.5 - 0.4 * high - 0.15 * medium;
  const reasons = [`${high} high-severity and ${medium} medium-severity business risks identified.`];
  if (o.litigation.material) {
    score -= 0.25;
    reasons.push('Material outstanding litigation disclosed.');
  }
  if (o.customerConcentration.level === 'high') {
    score -= 0.25;
    reasons.push('High customer or supplier concentration.');
  }
  if (o.growthDrivers.length >= 2) {
    score += 0.25;
    reasons.push(`${o.growthDrivers.length} identifiable growth drivers.`);
  }
  return {
    key: 'drhp',
    label: 'DRHP risks and growth',
    score: Math.max(0.25, clamp(score)),
    max: 2.5,
    reasons,
    metrics: { highRisks: high, mediumRisks: medium, growthDrivers: o.growthDrivers.length },
  };
}

export function buildScorecard(factors: FactorScore[]): Scorecard {
  const total = round(factors.reduce((s, f) => s + f.score, 0), 1);
  const verdict = total >= 7 ? 'APPLY' : total >= 5 ? 'APPLY_FOR_LISTING_GAINS' : 'AVOID';
  return {
    factors,
    total,
    verdict,
    verdictLabel: verdict === 'APPLY' ? 'Apply (long term)' : verdict === 'APPLY_FOR_LISTING_GAINS' ? 'Apply only for listing gains / with caution' : 'Avoid',
  };
}
