export type IpoCategoryTab = 'upcoming' | 'open' | 'closed' | 'listed';
export type MarketStatus = 'OPEN' | 'CLOSED';
export type ConnectionStatus = 'LIVE' | 'DEMO' | 'DISCONNECTED';

export interface LiveMarketIpoItem {
  id: string;
  symbol: string;
  companyName: string;
  status: 'Upcoming' | 'Open' | 'Closed' | 'Listed';
  series: 'EQ' | 'SME' | 'DEBT';
  priceBand: string;
  priceRange?: string; // alias for priceBand
  priceLow: number;
  priceHigh: number;
  lotSize: number;
  minInvestment?: number;
  issueSize: string;
  issueSizeCr?: number;
  openDate: string;
  closeDate: string;
  allotmentDate: string;
  listingDate: string;
  expectedListingDate?: string;
  registrar: string;
  registrarUrl?: string;
  lastUpdated?: string;

  // GMP metrics
  gmp: number;
  gmpPercent: number;
  isAiPredictedGmp?: boolean;
  predictedListingPrice?: number;

  // Subscription breakdown
  currentSubscription: number;
  retailSubscription: number;
  niiSubscription: number;
  qibSubscription: number;
  employeeSubscription?: number;
  remainingTime?: string;
  isClosingSoon?: boolean;

  // Secondary market metrics (when listed)
  isListed?: boolean;
  issuePrice?: number;
  listingPrice?: number;
  currentPrice?: number;
  previousClose?: number;
  dayChange?: number;
  dayChangePercent?: number;
  volume?: number;
  marketStatus?: 'OPEN' | 'CLOSED';
  isWatchlisted?: boolean;

  // Provenance (Supabase read path). When a has…Data flag is false the matching numbers are
  // placeholders (0) and the UI must show "—" instead.
  hasGmpData?: boolean;
  hasSubscriptionData?: boolean;
  gmpSource?: string;
  gmpUpdatedAt?: string;
  subscriptionUpdatedAt?: string;
  quoteUpdatedAt?: string;
  dataSource?: string;
  registrarSlug?: string;
  /** Exchanges the issue lists on, as stored (for example "BSE, NSE", "NSE SME", "BSE SME"). */
  exchange?: string;
  rhpUrl?: string;
  drhpUrl?: string;
  freshIssueCr?: number;
  ofsCr?: number;
  ofsPercent?: number;
  sector?: string;
  peRatio?: number;
  listingGainPct?: number;
  /** Latest DRHP analyst rating (4-factor checklist out of 10), when the RHP/DRHP has been analysed. */
  drhpRating?: {
    score: number;
    verdict: 'APPLY' | 'APPLY_FOR_LISTING_GAINS' | 'AVOID' | string;
    verdictLabel: string;
    analysedAt: string;
    documentKind: string | null;
  };
  /** When the card last received live data (client side). */
  liveCheckedAt?: string;
}

export interface IpoSubscriptionDetails {
  symbol: string;
  companyName: string;
  retail: number;
  nii: number;
  qib: number;
  employee?: number;
  total: number;
  totalSharesBid?: number;
  allotmentDate?: string;
  listingDate?: string;
  recordedAt: string;
}

export interface GmpHistoryPoint {
  date: string;
  time?: string;
  timestamp: number;
  gmp: number;
  gmpPercent?: number;
  estimatedListingPrice?: number;
}

export interface GmpSourceBreakdown {
  sourceName: string;
  gmp: number;
  lastUpdated: string;
  reliability: 'HIGH' | 'MEDIUM' | 'UNOFFICIAL';
}

export interface GmpTrendResponse {
  symbol: string;
  companyName: string;
  currentGmp: number;
  gmpChange: number;
  highestGmp: number;
  lowestGmp: number;
  timeframe: '1D' | '7D' | '1M' | 'All';
  points: GmpHistoryPoint[];
  history: GmpHistoryPoint[]; // alias to points
  disclaimer: string;
  sources?: GmpSourceBreakdown[];
  consensusConfidence?: 'HIGH' | 'MEDIUM' | 'LOW';
  sourceSpreadPct?: number;
  freshnessLabel?: string;
}

export interface MarketQuoteData {
  symbol: string;
  ltp: number;
  open: number;
  high: number;
  low: number;
  previousClose: number;
  volume: number;
  change: number;
  changePercent: number;
  timestamp: string;
  isMock?: boolean;
}

export interface MarketOhlcCandle {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface LiveMarketOverviewResponse {
  success: boolean;
  marketStatus: MarketStatus;
  connectionStatus: ConnectionStatus;
  isMock: boolean;
  lastUpdated: string;
  overview: {
    upcomingCount: number;
    openCount: number;
    closingSoonCount: number;
    recentlyListedCount: number;
    totalTrackedCount: number;
  };
  topGainer?: LiveMarketIpoItem;
  topSubscribed?: LiveMarketIpoItem;
  topGmp?: LiveMarketIpoItem;
  alerts?: MarketAlertItem[];
  /** Where the IPO list came from ('database' | 'nse-fallback' | 'mock'). */
  dataSource?: 'database' | 'nse-fallback' | 'mock';
  /** Set when the database could not be used ('database-empty' | 'database-unreachable' | 'fallback-failed'). */
  dataWarning?: 'database-empty' | 'database-unreachable' | 'fallback-failed';
}

export interface MarketAlertItem {
  id: string;
  type: 'SUBSCRIPTION' | 'GMP' | 'CLOSING_SOON' | 'ALLOTMENT' | 'LISTED' | 'PRICE_MOVE';
  title: string;
  message: string;
  symbol: string;
  timestamp: string;
  read: boolean;
}
