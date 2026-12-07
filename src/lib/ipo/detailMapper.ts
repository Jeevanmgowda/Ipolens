import type { LiveMarketIpoItem } from '@/types/liveMarket';
import type { LiveIpoDetail, LiveIpoSummary } from '@/types/ipo';

/**
 * Pure mappers from the card item (LiveMarketIpoItem) to the legacy NSE-shaped payloads.
 * No server imports, so the browser can render a Details view straight from card data.
 */

const legacyStatus = (s: LiveMarketIpoItem['status']): LiveIpoSummary['status'] =>
  s === 'Open' ? 'Active' : s === 'Upcoming' ? 'Forthcoming' : s;

export function toLiveIpoSummary(i: LiveMarketIpoItem): LiveIpoSummary {
  return {
    symbol: i.symbol,
    companyName: i.companyName,
    series: i.series,
    status: legacyStatus(i.status),
    issueStartDate: i.openDate,
    issueEndDate: i.closeDate,
    issuePrice: i.priceBand,
    priceBand: i.priceBand,
    priceLow: i.priceLow || undefined,
    priceHigh: i.priceHigh || undefined,
    lotSize: i.lotSize || undefined,
    minInvestment: i.minInvestment,
    issueSize: i.issueSize,
    issueSizeCr: i.issueSizeCr,
    noOfTime: i.hasSubscriptionData ? i.currentSubscription.toFixed(2) : undefined,
    gmpEstimate: i.hasGmpData ? i.gmp : undefined,
    gmpPercent: i.hasGmpData ? i.gmpPercent : undefined,
    retailSubscription: i.hasSubscriptionData ? i.retailSubscription : undefined,
    niiSubscription: i.hasSubscriptionData ? i.niiSubscription : undefined,
    qibSubscription: i.hasSubscriptionData ? i.qibSubscription : undefined,
    employeeSubscription: i.employeeSubscription,
    remainingTime: i.remainingTime,
    registrarName: i.registrar,
    registrarUrl: i.registrarUrl,
    isListed: i.isListed,
    listingPrice: i.listingPrice !== undefined ? String(i.listingPrice) : undefined,
    previousClose: i.previousClose,
    listingDate: i.listingDate,
    expectedListingDate: i.expectedListingDate,
  };
}

const KNOWN_SLUGS = new Set(['linkintime', 'kfintech', 'bigshare', 'cameo', 'maashitla']);

export function toLiveIpoDetail(i: LiveMarketIpoItem): LiveIpoDetail {
  const bidDetails = i.hasSubscriptionData
    ? [
        { category: 'Qualified Institutional (QIB)', noOfSharesOffered: '—', noOfTime: i.qibSubscription.toFixed(2), noOfsharesBid: '—' },
        { category: 'Non-Institutional Investors (NII)', noOfSharesOffered: '—', noOfTime: i.niiSubscription.toFixed(2), noOfsharesBid: '—' },
        { category: 'Retail Individual (RII)', noOfSharesOffered: '—', noOfTime: i.retailSubscription.toFixed(2), noOfsharesBid: '—' },
        ...(i.employeeSubscription !== undefined
          ? [{ category: 'Employees', noOfSharesOffered: '—', noOfTime: i.employeeSubscription.toFixed(2), noOfsharesBid: '—' }]
          : []),
      ]
    : [];
  return {
    symbol: i.symbol,
    companyName: i.companyName,
    series: i.series,
    status: legacyStatus(i.status),
    issueStartDate: i.openDate,
    issueEndDate: i.closeDate,
    issuePrice: i.priceBand,
    lotSize: i.lotSize,
    minInvestment: i.minInvestment ?? 0,
    issueSizeShares: i.issueSize,
    issueSizeCr: i.issueSizeCr,
    timestamp: i.subscriptionUpdatedAt || i.lastUpdated,
    noOfTimesIssueSubscribed: i.hasSubscriptionData ? i.currentSubscription.toFixed(2) : undefined,
    bidDetails,
    biddingDetails: {},
    graphData: [],
    registrarName: i.registrar,
    registrarUrl: i.registrarUrl || '',
    registrarSlug: (i.registrarSlug && KNOWN_SLUGS.has(i.registrarSlug) ? i.registrarSlug : 'other') as LiveIpoDetail['registrarSlug'],
    retailSubscription: i.hasSubscriptionData ? i.retailSubscription : undefined,
    niiSubscription: i.hasSubscriptionData ? i.niiSubscription : undefined,
    qibSubscription: i.hasSubscriptionData ? i.qibSubscription : undefined,
    employeeSubscription: i.employeeSubscription,
    remainingTime: i.remainingTime,
    isListed: i.isListed,
    listingPrice: i.listingPrice,
    currentPrice: i.currentPrice,
    previousClose: i.previousClose,
    dayChange: i.dayChange,
    dayChangePercent: i.dayChangePercent,
    volume: i.volume,
    gmpEstimate: i.hasGmpData ? i.gmp : undefined,
    expectedListingGainPct: i.hasGmpData ? i.gmpPercent : undefined,
    freshIssueCr: i.freshIssueCr,
    ofsCr: i.ofsCr,
  };
}
