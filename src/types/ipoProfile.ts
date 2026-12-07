/**
 * Offer profile of an IPO as published on its InvestorGain page (which reproduces the RHP):
 * objects of the issue, restated financials and the anchor book. Every figure is copied from
 * the source; anything the source does not publish stays null or empty.
 */

export interface IpoIssueObject {
  purpose: string;
  /** Estimated amount in ₹ crore; null when the RHP gives none (e.g. general corporate purposes). */
  amountCr: number | null;
}

export interface IpoFinancialPeriod {
  /** Period label as published, e.g. "31 Mar 2026" or "30 Sep 2026". */
  periodEnded: string;
  assetsCr: number | null;
  totalIncomeCr: number | null;
  ebitdaCr: number | null;
  patCr: number | null;
  netWorthCr: number | null;
  reservesCr: number | null;
  totalBorrowingCr: number | null;
}

export interface IpoAnchorAllottee {
  name: string;
  shares: number | null;
  amountCr: number | null;
}

export interface IpoAnchorBook {
  bidDate: string | null;
  price: number | null;
  totalShares: number | null;
  /** Total anchor book in ₹ crore. */
  amountCr: number | null;
  /** Allottees in the order published (largest first on the source). */
  anchors: IpoAnchorAllottee[];
  /** False when the source shows only part of the allottee list. */
  listComplete: boolean;
}

export interface IpoProfile {
  /** Null when the source does not list objects (for example a pure offer for sale). */
  objects: IpoIssueObject[] | null;
  financials: IpoFinancialPeriod[];
  /** Null until the anchor book is allotted and published. */
  anchorBook: IpoAnchorBook | null;
  /** Scheduled anchor bidding date (ISO), when announced. */
  anchorBidDate: string | null;
  /** The page the figures were read from. */
  sourceUrl: string;
}
