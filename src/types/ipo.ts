import type { IpoAnchorBook, IpoFinancialPeriod, IpoIssueObject } from './ipoProfile';

export type IpoStatus ='upcoming' | 'open' | 'closed' | 'listed' | 'Active' | 'Forthcoming' | 'Closed' | 'Listed';
export type IssueType = 'regular' | 'sme';
export type IpoSeries = 'EQ' | 'SME' | 'DEBT';

export interface UnifiedIPO {
  id: string;
  symbol: string;
  companyName: string;
  issueType: IssueType;
  status: 'upcoming' | 'open' | 'closed' | 'listed';
  priceBandMin: number;
  priceBandMax: number;
  lotSize: number;
  openDate: string;
  closeDate: string;
  listingDate?: string;
  issueSizeInCrores?: number;
  subscriptionTotal?: number;
  subscriptionRetail?: number;
  subscriptionHni?: number;
  subscriptionQib?: number;
  registrar?: string;
  instrumentKey?: string; // e.g. NSE_EQ|INE... for listed stocks
  isin?: string;
  cutOffPrice?: number;
  listingPrice?: number;
  issuePrice?: number;
  currentPrice?: number;
  previousClose?: number;
  dayChange?: number;
  dayChangePercent?: number;
  volume?: number;
  // Hybrid GMP Layer
  gmp: number;
  expectedListingGainPct: number; // Formula: (gmp / priceBandMax) * 100
}

export interface CandleData {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface LiveIpoSummary {
  symbol: string;
  companyName: string;
  series: IpoSeries;
  status: IpoStatus;
  issueStartDate: string;
  issueEndDate: string;
  issuePrice: string;
  priceBand?: string;
  priceLow?: number;
  priceHigh?: number;
  lotSize?: string | number;
  minInvestment?: number;
  issueSize?: string;
  issueSizeCr?: number;
  noOfSharesOffered?: string;
  noOfsharesBid?: string;
  noOfTime?: string; // Overall subscription multiple e.g. "1.16"
  isBse?: string;
  gmpEstimate?: number; // Estimated GMP in INR
  gmpPercent?: number;  // Estimated gain %
  retailSubscription?: number;
  niiSubscription?: number;
  qibSubscription?: number;
  employeeSubscription?: number;
  remainingTime?: string;
  registrarName?: string;
  registrarUrl?: string;
  isListed?: boolean;
  listingPrice?: string;
  previousClose?: number;
  listingDate?: string;
  expectedListingDate?: string;
}

export interface BidCategoryDetail {
  category: string;
  noOfSharesOffered: string;
  noOfTime: string; // Subscription multiplier e.g. "0.22"
  noOfsharesBid: string;
  srNo?: string;
}

export interface PricePointBid {
  price: string;
  shares: string;
  percentage?: number;
}

export interface IpoGraphPoint {
  type: string; // Price point e.g. "1785" or "Cut-off"
  value: string; // Percentage / share weight
}

export interface LiveIpoDetail {
  symbol: string;
  companyName: string;
  series: IpoSeries;
  status: IpoStatus;
  issueStartDate: string;
  issueEndDate: string;
  issuePrice: string;
  lotSize: number;
  minInvestment: number;
  issueSizeShares?: string;
  issueSizeCr?: number;
  totalBidReceived?: string;
  timestamp?: string;
  noOfTimesIssueSubscribed?: string;
  bidDetails: BidCategoryDetail[];
  biddingDetails: Record<string, string>;
  graphData: IpoGraphPoint[];
  registrarName: string;
  registrarUrl: string;
  registrarSlug: 'linkintime' | 'kfintech' | 'bigshare' | 'cameo' | 'maashitla' | 'other';
  retailSubscription?: number;
  niiSubscription?: number;
  qibSubscription?: number;
  employeeSubscription?: number;
  remainingTime?: string;
  isListed?: boolean;
  listingPrice?: number | string;
  currentPrice?: number;
  previousClose?: number;
  dayChange?: number;
  dayChangePercent?: number;
  volume?: number;
  gmpEstimate?: number;
  expectedListingGainPct?: number;
  /** Objects of the issue as published; null/absent when the source lists none. */
  objectsOfIssue?: IpoIssueObject[] | null;
  leadManagers?: string[];
  /** Anchor allocation, once allotted and published. */
  anchorBook?: IpoAnchorBook | null;
  /** Scheduled anchor bidding date (ISO), when announced. */
  anchorBidDate?: string | null;
  /** Restated financials per period, ₹ crore. */
  financials?: IpoFinancialPeriod[];
  freshIssueCr?: number;
  ofsCr?: number;
  rhpUrl?: string | null;
  drhpUrl?: string | null;
  /** Where the offer profile was read from and when. */
  profileSource?: { name: string; url: string; fetchedAt: string | null } | null;
  /** Day range from the live quote, when one was fetched. */
  dayHigh?: number;
  dayLow?: number;
  /** Where the price came from and when: a live exchange quote, or the last stored one. */
  quote?: { provider: string; asOf: string; live: boolean } | null;
  /** NSE session state when the detail was built. */
  marketStatus?: 'OPEN' | 'CLOSED';
  gmpUpdatedAt?: string | null;
  gmpSource?: string | null;
  subscriptionUpdatedAt?: string | null;
  /** True when this request re-read the IPO from its source because the stored copy was stale. */
  refreshedFromSource?: boolean;
  /** When the server built this response. */
  fetchedAt?: string;
}
