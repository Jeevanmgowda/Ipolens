import { logger } from '@/lib/logger.util';
import { NextResponse } from 'next/server';
import { fetchLiveIpoDetail } from '@/services/nseIpoService';
import { IpoService } from '@/services/ipoService';
import { LiveIpoDetail } from '@/types/ipo';
import { IpoAggregatorService } from '@/lib/services/ipo-aggregator.service';
import { isDatabaseConfigured } from '@/db';
import { clearSupabaseIpoCache, toLiveIpoDetail } from '@/services/supabaseIpoProvider';
import { MarketDataService } from '@/lib/services/market-data.service';
import { refreshActiveIpos } from '@/lib/ingestion/active-refresh';
import { getNseMarketStatus } from '@/lib/marketHours';
import { getCanonicalSymbol } from '@/lib/utils/ipoDeduplication';
import { IpoRepository } from '@/lib/repositories/ipo.repository';
import { getIpoProfile } from '@/lib/services/ipo-profile.service';

/** Resolves with the promise's value, or rejects after `ms` so a slow upstream cannot stall the page. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
}
import { errorDetail } from '@/lib/security/apiError';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  props: { params: Promise<{ symbol: string }> }
) {
  try {
    const params = await props.params;
    const symbol = params.symbol;

    if (!symbol) {
      return NextResponse.json({ success: false, error: 'Symbol parameter is required' }, { status: 400 });
    }

    // Supabase is the store for every IPO; nothing below is consulted when it is configured.
    if (isDatabaseConfigured()) {
      // An open, upcoming or not-yet-listed IPO whose stored copy is older than its freshness
      // window (3 min for open issues in market hours, else 15 min) is re-read from InvestorGain
      // first, so subscription and GMP are current even when no scheduled sync is running.
      const refresh = await withTimeout(refreshActiveIpos({ symbols: [getCanonicalSymbol(symbol)], maxPerCall: 1 }), 8_000).catch(() => null);
      if (refresh?.refreshed.length) clearSupabaseIpoCache();

      const ipo = await IpoService.getIpoDetails(symbol);
      if (!ipo) {
        return NextResponse.json({ success: false, error: `IPO "${symbol}" was not found.` }, { status: 404 });
      }
      const isListed = ipo.isListed || ipo.status === 'Listed';
      // Offer profile (objects, lead managers, anchor book, financials) and the live quote load
      // together; a profile missing or stale in the store is read from its source page.
      const [profileRes, qRes] = await Promise.all([
        IpoRepository.getById(ipo.id)
          .then((rec) => (rec ? withTimeout(getIpoProfile(rec), 8_000) : null))
          .catch(() => null),
        isListed ? MarketDataService.getQuotes([ipo.symbol]).catch(() => null) : Promise.resolve(null),
      ]);
      const liveQuote = qRes?.quotes?.[ipo.symbol] ?? null;
      const profile = profileRes?.profile ?? null;
      return NextResponse.json({
        success: true,
        data: {
          ...toLiveIpoDetail(ipo),
          ...(liveQuote
            ? {
                currentPrice: liveQuote.ltp,
                previousClose: liveQuote.previousClose,
                dayChange: liveQuote.change,
                dayChangePercent: liveQuote.changePercent,
                volume: liveQuote.volume,
                dayHigh: liveQuote.high,
                dayLow: liveQuote.low,
              }
            : {}),
          // Where each figure came from and when, so the pop-up can say how fresh it is.
          quote: liveQuote
            ? { provider: liveQuote.provider, asOf: new Date(liveQuote.timestamp).toISOString(), live: true }
            : ipo.currentPrice && ipo.quoteUpdatedAt
            ? { provider: 'stored', asOf: ipo.quoteUpdatedAt, live: false }
            : null,
          marketStatus: getNseMarketStatus(),
          gmpUpdatedAt: ipo.gmpUpdatedAt ?? null,
          gmpSource: ipo.gmpSource ?? null,
          subscriptionUpdatedAt: ipo.subscriptionUpdatedAt ?? null,
          objectsOfIssue: profile?.objects ?? null,
          leadManagers: profileRes?.leadManagers ?? [],
          anchorBook: profile?.anchorBook ?? null,
          anchorBidDate: profile?.anchorBidDate ?? null,
          financials: profile?.financials ?? [],
          profileSource: profile ? { name: 'InvestorGain', url: profile.sourceUrl, fetchedAt: profileRes?.fetchedAt ?? null } : null,
          refreshedFromSource: Boolean(refresh?.refreshed.length || profileRes?.refreshed),
          fetchedAt: new Date().toISOString(),
          rhpUrl: ipo.rhpUrl,
          drhpUrl: ipo.drhpUrl,
          dataSource: ipo.dataSource,
          lastUpdated: ipo.lastUpdated,
        },
        source: ipo.dataSource || 'Supabase',
      });
    }

    // 1. Check Unified IPO pipeline first (Upstox + Hybrid GMP)
    const unifiedIpo = await IpoAggregatorService.getUnifiedIpoById(symbol);
    if (unifiedIpo) {
      return NextResponse.json({
        success: true,
        data: unifiedIpo,
        source: 'Upstox API v2 / IPOLENS Hybrid Aggregator',
      });
    }

    let detail = await fetchLiveIpoDetail(symbol);

    // Fallback to IpoService if not found directly in NSE scraper cache
    if (!detail) {
      const liveIpo = await IpoService.getIpoDetails(symbol);
      if (liveIpo) {
        detail = {
          symbol: liveIpo.symbol,
          companyName: liveIpo.companyName,
          series: liveIpo.series,
          status: liveIpo.status === 'Open' ? 'Active' : liveIpo.status === 'Upcoming' ? 'Forthcoming' : liveIpo.status === 'Listed' ? 'Listed' : 'Closed',
          issueStartDate: liveIpo.openDate,
          issueEndDate: liveIpo.closeDate,
          issuePrice: liveIpo.priceRange || liveIpo.priceBand,
          lotSize: liveIpo.lotSize,
          minInvestment: liveIpo.minInvestment || (liveIpo.priceHigh * liveIpo.lotSize),
          issueSizeShares: liveIpo.issueSize,
          issueSizeCr: liveIpo.issueSizeCr,
          totalBidReceived: `${Math.round(liveIpo.currentSubscription * liveIpo.lotSize * 1000).toLocaleString('en-IN')} shares`,
          timestamp: liveIpo.lastUpdated || new Date().toISOString(),
          noOfTimesIssueSubscribed: liveIpo.currentSubscription.toFixed(2),
          bidDetails: [
            { category: 'Qualified Institutional (QIB)', noOfSharesOffered: '50%', noOfTime: (liveIpo.qibSubscription || 0).toFixed(2), noOfsharesBid: 'Live Book' },
            { category: 'Non-Institutional Investors (NII)', noOfSharesOffered: '15%', noOfTime: (liveIpo.niiSubscription || 0).toFixed(2), noOfsharesBid: 'Live Book' },
            { category: 'Retail Individual (RII)', noOfSharesOffered: '35%', noOfTime: (liveIpo.retailSubscription || 0).toFixed(2), noOfsharesBid: 'Live Book' },
            ...(liveIpo.employeeSubscription ? [{ category: 'Employees Reservation', noOfSharesOffered: 'Reserved', noOfTime: (liveIpo.employeeSubscription).toFixed(2), noOfsharesBid: 'Live Book' }] : []),
          ],
          biddingDetails: {
            'Cut-off': '84%',
            'Cap Price': '12%',
            'Others': '4%',
          },
          graphData: [
            { type: `${liveIpo.priceHigh}`, value: '78' },
            { type: 'Cut-off', value: '84' },
          ],
          registrarName: liveIpo.registrar,
          registrarUrl: liveIpo.registrarUrl || 'https://linkintime.co.in',
          registrarSlug: 'linkintime',
          isListed: liveIpo.status === 'Listed',
          listingPrice: liveIpo.listingPrice,
          currentPrice: liveIpo.currentPrice,
          previousClose: liveIpo.previousClose,
          dayChange: liveIpo.dayChange,
          dayChangePercent: liveIpo.dayChangePercent,
          volume: liveIpo.volume,
        };
      }
    }

    if (!detail) {
      return NextResponse.json(
        { success: false, error: `IPO details for symbol "${symbol}" not found on NSE India or Live Market Registry` },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      data: detail,
      source: 'National Stock Exchange of India (NSE) / IPOLENS Service',
    });
  } catch (error) {
    logger.error('API Error in /api/ipos/[symbol]:', { err: error });
    return NextResponse.json(
      { success: false, error: 'Failed to fetch live IPO detail', ...errorDetail(error) },
      { status: 500 }
    );
  }
}
