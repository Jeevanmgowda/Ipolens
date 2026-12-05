/**
 * SEBI anchor-investor lock-in schedule (pure, client-safe).
 *
 * Under SEBI ICDR, 50% of the shares allotted to anchor investors are locked in for 30 days from
 * allotment and the other 50% for 90 days. The dates and anchor share counts come from the IPO
 * store (InvestorGain data in `ipos.raw`); prices from the exchange quotes table. Nothing here is
 * invented: when a number is not known it is null and the UI says so.
 *
 * The overhang risk is a transparent rule, not a prediction: it looks at the NEXT tranche only —
 * how soon it unlocks, how large it is versus the issue, and how far the share trades above the
 * anchor price (anchors in profit have a reason to sell).
 */

export type TrancheStatus = 'EXPIRED' | 'IMMINENT' | 'UPCOMING';
export type OverhangRisk = 'HIGH' | 'MEDIUM' | 'LOW' | 'RELEASED';

export interface AnchorTranche {
  expiryDate: string; // YYYY-MM-DD
  daysRemaining: number; // 0 once expired
  status: TrancheStatus;
  /** Shares unlocking in this tranche (50% of anchor shares); null when not disclosed yet. */
  sharesUnlocked: number | null;
  /** Value of those shares at the record's `valueBasis` price, in INR crore; null when unknown. */
  valueCr: number | null;
  /** Value of those shares at the anchor (issue) price, in INR crore: what the anchors paid. */
  valueAtIssueCr: number | null;
}

/** Which price the market values use: the last exchange price, or the issue price before listing. */
export type ValueBasis = 'MARKET' | 'ISSUE';

export interface AnchorLockInRecord {
  symbol: string;
  companyName: string;
  series: 'EQ' | 'SME';
  status: string; // IPO status: Upcoming | Open | Closed | Listed
  listingDate: string | null;
  /** Anchor allotment price (the upper end of the band). */
  issuePrice: number | null;
  /** Last exchange price, if the share has listed and a quote is stored. */
  currentPrice: number | null;
  priceAsOf: string | null;
  /** Gain of the current price over the anchor price, %. */
  anchorGainPct: number | null;
  totalAnchorShares: number | null;
  /** Anchor book as disclosed: anchor shares x anchor price, INR crore. */
  anchorBookCr: number | null;
  /** Anchor shares valued at `valueBasis` (current price if listed, else issue price), INR crore. */
  totalAnchorValueCr: number | null;
  /** The price `totalAnchorValueCr` and the tranche `valueCr` use; null when no price is known. */
  valueBasis: ValueBasis | null;
  valuePrice: number | null;
  /** Next tranche as a % of the total issue size. */
  nextUnlockPctOfIssue: number | null;
  issueSizeCr: number | null;
  anchor30Day: AnchorTranche;
  anchor90Day: AnchorTranche;
  supplyRiskLevel: OverhangRisk;
  supplyRiskNotice: string;
}

export interface AnchorSourceRow {
  symbol: string;
  companyName: string;
  series: string | null;
  status: string;
  listingDate: string | null;
  issuePrice: number | null;
  issueSizeCr: number | null;
  anchorLockin30: string | null;
  anchorLockin90: string | null;
  anchorShares: number | null;
  ltp: number | null;
  quoteAt: string | null;
}

const DAY_MS = 86_400_000;
const isoDate = /^\d{4}-\d{2}-\d{2}$/;

/** Today's date in India (YYYY-MM-DD). */
export function istToday(now = new Date()): string {
  return new Date(now.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / DAY_MS);
}

const round = (n: number, d = 2) => Number(n.toFixed(d));
const positive = (n: number | null | undefined): number | null => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);

function tranche(expiry: string, today: string, shares: number | null, price: number | null, issuePrice: number | null): AnchorTranche {
  const days = daysBetween(today, expiry);
  // A lock-in "for 30 days" ends on the expiry date: the shares can trade from the next day.
  const status: TrancheStatus = days < 0 ? 'EXPIRED' : days <= 7 ? 'IMMINENT' : 'UPCOMING';
  return {
    expiryDate: expiry,
    daysRemaining: Math.max(0, days),
    status,
    sharesUnlocked: shares,
    valueCr: shares !== null && price !== null ? round((shares * price) / 1e7) : null,
    valueAtIssueCr: shares !== null && issuePrice !== null ? round((shares * issuePrice) / 1e7) : null,
  };
}

function formatCr(n: number): string {
  return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr`;
}

export function assessOverhang(
  r: Pick<AnchorLockInRecord, 'anchor30Day' | 'anchor90Day' | 'anchorGainPct' | 'nextUnlockPctOfIssue' | 'status'> & Partial<Pick<AnchorLockInRecord, 'valueBasis'>>
): {
  level: OverhangRisk;
  notice: string;
} {
  const next = r.anchor30Day.status !== 'EXPIRED' ? r.anchor30Day : r.anchor90Day.status !== 'EXPIRED' ? r.anchor90Day : null;
  if (!next) return { level: 'RELEASED', notice: 'Both anchor tranches have unlocked; no anchor lock-in supply remains.' };
  const which = next === r.anchor30Day ? '30-day' : '90-day';
  const when = next.daysRemaining === 0 ? 'today' : `in ${next.daysRemaining} day${next.daysRemaining === 1 ? '' : 's'}`;
  const basis = r.valueBasis === 'MARKET' ? " at today's price" : r.valueBasis === 'ISSUE' ? ' at the issue price' : '';
  const size = next.valueCr !== null ? `, worth ${formatCr(next.valueCr)}${basis}` : '';
  const base = `The ${which} tranche (50% of anchor shares${size}) unlocks ${when}`;

  if (r.status !== 'Listed' || r.anchorGainPct === null) {
    return {
      level: next.daysRemaining <= 30 && (r.nextUnlockPctOfIssue ?? 0) >= 15 ? 'MEDIUM' : 'LOW',
      notice: `${base}. ${r.status === 'Listed' ? 'No exchange price yet' : 'Not listed yet'}, so the anchors' profit cannot be measured.`,
    };
  }

  const gain = r.anchorGainPct;
  const pct = r.nextUnlockPctOfIssue;
  const near = next.daysRemaining <= 15;
  const large = pct !== null && pct >= 15;
  let level: OverhangRisk = 'LOW';
  if (near && gain >= 20 && (large || gain >= 50)) level = 'HIGH';
  // A large tranche is still supply even with a small gain; anchors under water rarely sell.
  else if ((next.daysRemaining <= 30 && gain >= 10) || (near && large && gain >= 0)) level = 'MEDIUM';

  const profit =
    gain >= 0 ? `anchors are ${round(gain, 1)}% in profit, which gives them a reason to sell` : `anchors are ${round(-gain, 1)}% below their price, so selling would book a loss`;
  const share = pct !== null ? ` It is ${round(pct, 1)}% of the issue size.` : '';
  return { level, notice: `${base}; ${profit}.${share}` };
}

/** Builds one record from the stored IPO row and its latest quote. Returns null without valid dates. */
export function buildAnchorRecord(row: AnchorSourceRow, today: string): AnchorLockInRecord | null {
  if (!row.anchorLockin30 || !row.anchorLockin90 || !isoDate.test(row.anchorLockin30) || !isoDate.test(row.anchorLockin90)) return null;
  const issuePrice = positive(row.issuePrice);
  const currentPrice = row.status === 'Listed' ? positive(row.ltp) : null;
  const refPrice = currentPrice ?? issuePrice;
  const totalShares = positive(row.anchorShares); // 0 means "not allotted / not disclosed yet"
  const half = totalShares !== null ? Math.floor(totalShares / 2) : null;
  const anchor30Day = tranche(row.anchorLockin30, today, half, refPrice, issuePrice);
  const anchor90Day = tranche(row.anchorLockin90, today, totalShares !== null ? totalShares - (half ?? 0) : null, refPrice, issuePrice);
  const issueSizeCr = positive(row.issueSizeCr);
  const next = anchor30Day.status !== 'EXPIRED' ? anchor30Day : anchor90Day.status !== 'EXPIRED' ? anchor90Day : null;
  const nextAtIssue = next?.sharesUnlocked && issuePrice ? (next.sharesUnlocked * issuePrice) / 1e7 : null;

  const record: AnchorLockInRecord = {
    symbol: row.symbol,
    companyName: row.companyName,
    series: row.series === 'SME' ? 'SME' : 'EQ',
    status: row.status,
    listingDate: row.listingDate,
    issuePrice,
    currentPrice,
    priceAsOf: currentPrice !== null ? row.quoteAt : null,
    anchorGainPct: currentPrice !== null && issuePrice ? round(((currentPrice - issuePrice) / issuePrice) * 100) : null,
    totalAnchorShares: totalShares,
    anchorBookCr: totalShares !== null && issuePrice !== null ? round((totalShares * issuePrice) / 1e7) : null,
    totalAnchorValueCr: totalShares !== null && refPrice !== null ? round((totalShares * refPrice) / 1e7) : null,
    valueBasis: currentPrice !== null ? 'MARKET' : issuePrice !== null ? 'ISSUE' : null,
    valuePrice: refPrice,
    nextUnlockPctOfIssue: nextAtIssue !== null && issueSizeCr ? round((nextAtIssue / issueSizeCr) * 100) : null,
    issueSizeCr,
    anchor30Day,
    anchor90Day,
    supplyRiskLevel: 'LOW',
    supplyRiskNotice: '',
  };
  const risk = assessOverhang(record);
  record.supplyRiskLevel = risk.level;
  record.supplyRiskNotice = totalShares === null ? `${risk.notice} The anchor allocation has not been disclosed yet.` : risk.notice;
  return record;
}

/**
 * Re-values a record with a newer exchange price (from the live quotes endpoint), keeping its
 * stored dates and disclosed anchor shares. Only listed IPOs take a price; an older quote is ignored.
 */
export function applyLivePrice(record: AnchorLockInRecord, ltp: number, at: string, today: string): AnchorLockInRecord {
  if (record.status !== 'Listed' || !(ltp > 0)) return record;
  if (record.priceAsOf && Date.parse(at) < Date.parse(record.priceAsOf)) return record;
  return (
    buildAnchorRecord(
      {
        symbol: record.symbol,
        companyName: record.companyName,
        series: record.series,
        status: record.status,
        listingDate: record.listingDate,
        issuePrice: record.issuePrice,
        issueSizeCr: record.issueSizeCr,
        anchorLockin30: record.anchor30Day.expiryDate,
        anchorLockin90: record.anchor90Day.expiryDate,
        anchorShares: record.totalAnchorShares,
        ltp,
        quoteAt: at,
      },
      today
    ) ?? record
  );
}

const RISK_ORDER: Record<OverhangRisk, number> = { HIGH: 0, MEDIUM: 1, LOW: 2, RELEASED: 3 };

/** Next unlock first; fully released IPOs last (most recent first). */
export function sortAnchorRecords(records: AnchorLockInRecord[]): AnchorLockInRecord[] {
  const nextDate = (r: AnchorLockInRecord) =>
    r.anchor30Day.status !== 'EXPIRED' ? r.anchor30Day.expiryDate : r.anchor90Day.status !== 'EXPIRED' ? r.anchor90Day.expiryDate : null;
  return [...records].sort((a, b) => {
    const na = nextDate(a);
    const nb = nextDate(b);
    if (na && nb) return na.localeCompare(nb) || RISK_ORDER[a.supplyRiskLevel] - RISK_ORDER[b.supplyRiskLevel];
    if (na) return -1;
    if (nb) return 1;
    return b.anchor90Day.expiryDate.localeCompare(a.anchor90Day.expiryDate);
  });
}
