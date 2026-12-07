'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useStableCallback } from '@/hooks/useStableCallback';
import { autoRefreshEnabled } from '@/lib/client/preferences';
import { getNseMarketStatus } from '@/lib/marketHours';
import { useLiveIpoQuotes } from '@/hooks/useLiveIpoQuotes';
import { Navbar } from '@/components/Navbar';
import { LiveMarketHeader } from '@/components/live-market/LiveMarketHeader';
import { IpoMarketOverview } from '@/components/live-market/IpoMarketOverview';
import { IpoCategoriesTabs, computeLiveMarketOverview, getEffectiveIpoStatus } from '@/components/live-market/IpoCategoriesTabs';
import { IpoDetailModal } from '@/components/radar/IpoDetailModal';
import { LiveGmpTrendChart } from '@/components/live-market/LiveGmpTrendChart';
import { LiveStockPriceChart } from '@/components/live-market/LiveStockPriceChart';
import { PreListingChart } from '@/components/live-market/PreListingChart';
import { MultiPanBiddingModal } from '@/components/pans/MultiPanBiddingModal';
import {
  LiveMarketIpoItem,
  LiveMarketOverviewResponse,
  MarketAlertItem,
} from '@/types/liveMarket';
import {
  X,
  TrendingUp,
  Flame,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { getCanonicalSymbol, isSameIpo, isFalseOrDemoSymbol } from '@/lib/utils/ipoDeduplication';
import { predictGmpForIpo } from '@/services/mlListingGainModel';
import { ipoDataNotice, type IpoCategoryResponseMeta } from '@/lib/utils/ipoDataNotice';

export default function LiveMarketPage() {
  const router = useRouter();

  // Dashboard state
  const [overviewData, setOverviewData] = useState<LiveMarketOverviewResponse | null>(null);
  const [ipos, setIpos] = useState<LiveMarketIpoItem[]>([]);
  const [watchlist, setWatchlist] = useState<string[]>([]);
  const [alerts, setAlerts] = useState<MarketAlertItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [lastUpdated, setLastUpdated] = useState<string>('');
  const [errorNotice, setErrorNotice] = useState<string | null>(null);

  // Active Modals state
  const [selectedIpoForDetail, setSelectedIpoForDetail] = useState<LiveMarketIpoItem | null>(null);
  const [detailModalTab, setDetailModalTab] = useState<'overview' | 'gmp' | 'chart'>('overview');
  const [selectedIpoForGmp, setSelectedIpoForGmp] = useState<LiveMarketIpoItem | null>(null);
  const [selectedIpoForStockChart, setSelectedIpoForStockChart] = useState<LiveMarketIpoItem | null>(null);

  // Multi-PAN Apply Modal
  const [isMultiApplyOpen, setIsMultiApplyOpen] = useState<boolean>(false);
  const [applyIpoData, setApplyIpoData] = useState<{
    symbol: string;
    companyName: string;
    price: number;
    lotSize: number;
  }>({
    symbol: 'JIOPLAT',
    companyName: 'Jio Platforms Limited',
    price: 450,
    lotSize: 33,
  });

  // Fetch initial live market data
  const fetchMarketData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setIsRefreshing(true);
    setErrorNotice(null);

    try {
      const [overviewRes, watchlistRes, upcomingRes, openRes, closedRes, listedRes] = await Promise.allSettled([
        fetch('/api/live-market'),
        fetch('/api/market/watchlist'),
        fetch('/api/ipos/upcoming'),
        fetch('/api/ipos/open'),
        fetch('/api/ipos/closed'),
        fetch('/api/ipos/listed'),
      ]);

      if (overviewRes.status === 'fulfilled') {
        const json: LiveMarketOverviewResponse = await overviewRes.value.json();
        if (json.success) {
          setOverviewData(json);
          setLastUpdated(json.lastUpdated || new Date().toLocaleTimeString('en-IN'));
          if (json.alerts) {
            setAlerts(json.alerts);
          }
        }
      } else {
        setErrorNotice('Live market feed temporarily unavailable. Displaying cached telemetry.');
      }

      const allItems: LiveMarketIpoItem[] = [];
      const categoryJsons: Array<IpoCategoryResponseMeta | null> = [];

      if (upcomingRes.status === 'fulfilled') {
        const uJson = await upcomingRes.value.json();
        categoryJsons.push(uJson);
        if (uJson.success && Array.isArray(uJson.data)) allItems.push(...uJson.data);
      }
      if (openRes.status === 'fulfilled') {
        const oJson = await openRes.value.json();
        categoryJsons.push(oJson);
        if (oJson.success && Array.isArray(oJson.data)) allItems.push(...oJson.data);
      }
      if (closedRes.status === 'fulfilled') {
        const cJson = await closedRes.value.json();
        categoryJsons.push(cJson);
        if (cJson.success && Array.isArray(cJson.data)) allItems.push(...cJson.data);
      }
      if (listedRes.status === 'fulfilled') {
        const lJson = await listedRes.value.json();
        categoryJsons.push(lJson);
        if (lJson.success && Array.isArray(lJson.data)) allItems.push(...lJson.data);
      }
      // Rejected requests count as failures; explain fallback or empty data instead of silent zeros.
      for (const r of [upcomingRes, openRes, closedRes, listedRes]) {
        if (r.status === 'rejected') categoryJsons.push(null);
      }
      const dataNotice = ipoDataNotice(categoryJsons);
      if (dataNotice) setErrorNotice(dataNotice);

      // Deduplicate by canonical symbol and company name across all category feeds
      const uniqueList: LiveMarketIpoItem[] = [];
      for (const item of allItems) {
        if (isFalseOrDemoSymbol(item.symbol)) continue;
        const canonical = getCanonicalSymbol(item.symbol);
        const dupIdx = uniqueList.findIndex((u) =>
          isSameIpo(u.symbol, u.companyName, canonical, item.companyName)
        );

        const rawPrices = String(item.priceBand || '').replace(/,/g, '').match(/\d+(?:\.\d+)?/g);
        const parsedMax = rawPrices && rawPrices.length > 0 ? parseFloat(rawPrices[rawPrices.length - 1]) : 100;
        const parsedMin = rawPrices && rawPrices.length > 0 ? parseFloat(rawPrices[0]) : 0;
        const pHigh = item.priceHigh || item.issuePrice || item.priceLow || (rawPrices ? parsedMax : 0);
        const pLow = item.priceLow || parsedMin || pHigh;

        const series = item.series === 'DEBT' ? 'DEBT' : (item.series === 'SME' ? 'SME' : 'EQ');
        const lot = series === 'DEBT' ? 1 : (item.lotSize && item.lotSize > 0 ? item.lotSize : 0); // 0 = unknown, shown as —
        const minInv = item.minInvestment || (lot && pHigh ? pHigh * lot : 0);

        const sanitizedItem: LiveMarketIpoItem = {
          ...item,
          symbol: canonical || item.symbol,
          id: (canonical || item.symbol).toLowerCase(),
          priceHigh: pHigh,
          priceLow: pLow,
          series,
          lotSize: lot,
          minInvestment: minInv,
        };

        if (dupIdx === -1) {
          uniqueList.push(sanitizedItem);
        } else {
          // Merge details prioritizing richer record
          const existing = uniqueList[dupIdx];
          const isMergedListed = Boolean(existing.isListed || item.isListed || existing.status === 'Listed' || item.status === 'Listed');
          const chosenSeries = (existing.series === 'SME' || sanitizedItem.series === 'SME') ? 'SME' : (existing.series === 'DEBT' || sanitizedItem.series === 'DEBT' ? 'DEBT' : 'EQ');
          const chosenLot = chosenSeries === 'DEBT' ? 1 : (existing.lotSize > 0 ? existing.lotSize : sanitizedItem.lotSize);
          const chosenMinInv = existing.minInvestment || sanitizedItem.minInvestment || existing.priceHigh * chosenLot;

          uniqueList[dupIdx] = {
            ...existing,
            ...sanitizedItem,
            symbol: canonical || existing.symbol,
            id: (canonical || existing.symbol).toLowerCase(),
            series: chosenSeries,
            lotSize: chosenLot,
            minInvestment: chosenMinInv,
            status: isMergedListed ? 'Listed' : (item.status === 'Open' || existing.status === 'Open' ? 'Open' : (sanitizedItem.status || existing.status)),
            isListed: isMergedListed,
            gmp: (sanitizedItem.gmp && sanitizedItem.gmp > 0) ? sanitizedItem.gmp : existing.gmp,
            gmpPercent: (sanitizedItem.gmpPercent && sanitizedItem.gmpPercent > 0) ? sanitizedItem.gmpPercent : existing.gmpPercent,
            isAiPredictedGmp: sanitizedItem.isAiPredictedGmp ?? existing.isAiPredictedGmp,
          };
        }
      }

      // Trained-model estimate for open and upcoming IPOs with no grey-market quote
      for (const ipo of uniqueList) {
        const eff = getEffectiveIpoStatus(ipo);
        if (eff !== 'listed' && ipo.series !== 'DEBT' && !ipo.hasGmpData && !ipo.isAiPredictedGmp && (!ipo.gmp || ipo.gmp <= 0) && ipo.priceHigh > 0) {
          const ml = predictGmpForIpo({
            symbol: ipo.symbol,
            companyName: ipo.companyName,
            price: ipo.priceHigh,
            series: ipo.series,
            currentSubscription: ipo.currentSubscription || 0,
            qibSubscription: ipo.qibSubscription || 0,
            retailSubscription: ipo.retailSubscription || 0,
            niiSubscription: ipo.niiSubscription || 0,
            status: eff === 'open' ? 'Open' : 'Upcoming',
          });
          if (ml.predictedGmp > 0) {
            ipo.gmp = ml.predictedGmp;
            ipo.gmpPercent = ml.predictedGainPct;
            ipo.isAiPredictedGmp = true;
            ipo.predictedListingPrice = ml.predictedListingPrice;
          }
        }
      }
      setIpos(uniqueList);

      // Dynamically initialize multi-apply modal with first real open IPO
      const firstOpen = uniqueList.find((i) => i.status === 'Open');
      if (firstOpen) {
        setApplyIpoData({
          symbol: firstOpen.symbol,
          companyName: firstOpen.companyName,
          price: firstOpen.priceHigh || firstOpen.priceLow || 0,
          lotSize: firstOpen.lotSize || 0,
        });
      }

      // Load watchlist
      if (watchlistRes.status === 'fulfilled') {
        const wJson = await watchlistRes.value.json();
        if (wJson.success && Array.isArray(wJson.symbols)) {
          setWatchlist(wJson.symbols);
        }
      }
    } catch (err) {
      console.error('Error fetching live market telemetry:', err);
      setErrorNotice('Live market connection interrupted. Displaying most recent available cache.');
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  // Initial load & periodic background refresh
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads server data / subscribes to the live stream when mounted; state is set by that external work
    fetchMarketData();

    // Auto-sync market overview every 60 seconds when tab is visible
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!autoRefreshEnabled()) return; // Settings > Market data
      fetchMarketData(true);
    }, 60000);

    return () => clearInterval(interval);
  }, [fetchMarketData]);

  // Live prices for listed IPOs: refresh cards in place.
  useLiveIpoQuotes(ipos, setIpos, watchlist);

  // Watchlist Toggle
  const handleToggleWatchlist = async (symbol: string) => {
    const isWatched = watchlist.includes(symbol);
    const updated = isWatched ? watchlist.filter((s) => s !== symbol) : [...watchlist, symbol];
    setWatchlist(updated);

    try {
      await fetch('/api/market/watchlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol, action: isWatched ? 'remove' : 'add' }),
      });
    } catch (e) {
      console.error('Failed to update watchlist on server:', e);
    }
  };

  // Open Details Modal with specific sub-tab
  const handleOpenDetails = (ipo: LiveMarketIpoItem, tab: 'overview' | 'gmp' | 'chart' = 'overview') => {
    setSelectedIpoForDetail(ipo);
    setDetailModalTab(tab);
  };

  const handleApplyWithPans = (
    symbol: string,
    companyName: string,
    price: number,
    lotSize: number
  ) => {
    setApplyIpoData({ symbol, companyName, price, lotSize });
    setIsMultiApplyOpen(true);
  };

  const handleAnalyzeAi = (symbol: string, companyName: string) => {
    router.push(`/?tab=analyst&symbol=${encodeURIComponent(symbol)}`);
  };

  // Dynamically compute live KPIs strictly synchronized with deduplicated effective IPO statuses
  const liveOverview = useMemo(() => computeLiveMarketOverview(ipos), [ipos]);

  const liveLastUpdated = useMemo(() => {
    let latestMs = 0;
    for (const item of ipos) {
      for (const ts of [item.quoteUpdatedAt, item.liveCheckedAt]) {
        if (ts) {
          const ms = new Date(ts).getTime();
          if (Number.isFinite(ms) && ms > latestMs) latestMs = ms;
        }
      }
    }
    if (latestMs > 0) {
      return new Date(latestMs).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
    return lastUpdated || 'Syncing...';
  }, [ipos, lastUpdated]);


  // Stable handlers so the memoized card list does not re-render when a modal opens.
  const stableToggleWatchlist = useStableCallback(handleToggleWatchlist);
  const stableOpenDetails = useStableCallback((ipo: LiveMarketIpoItem) => handleOpenDetails(ipo, 'overview'));
  const stableOpenGmp = useStableCallback((ipo: LiveMarketIpoItem) => setSelectedIpoForGmp(ipo));
  const stableOpenChart = useStableCallback((ipo: LiveMarketIpoItem) => setSelectedIpoForStockChart(ipo));
  return (
    <div className="min-h-screen flex flex-col bg-canvas text-slate-100 selection:bg-emerald-500/30 selection:text-white">
      {/* Global Navigation Bar */}
      <Navbar
        activeTab="radar"
        activeIpoCount={liveOverview.openCount}
        isRefreshing={isRefreshing}
        onRefresh={() => fetchMarketData(false)}
        lastUpdatedTime={lastUpdated}
      />

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Error / Fallback Banner if API drops */}
        {errorNotice && (
          <div className="flex items-center justify-between p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-300 text-xs animate-in fade-in">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>{errorNotice}</span>
            </div>
            <button
              onClick={() => fetchMarketData(false)}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 font-semibold cursor-pointer transition"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Retry</span>
            </button>
          </div>
        )}

        {/* 1. LIVE MARKET HEADER */}
        <LiveMarketHeader
          marketStatus={overviewData?.marketStatus || getNseMarketStatus()}
          lastUpdated={liveLastUpdated}
          isRefreshing={isRefreshing}
          connectionStatus={overviewData?.connectionStatus || (overviewData?.isMock ? 'DEMO' : 'LIVE')}
          isMock={overviewData?.isMock ?? false}
          alerts={alerts}
          onRefresh={() => fetchMarketData(false)}
        />

        {/* 2. IPO MARKET OVERVIEW STATS */}
        <IpoMarketOverview
          overview={liveOverview}
          topGainer={liveOverview.topGainer}
          topSubscribed={liveOverview.topSubscribed}
          topGmp={liveOverview.topGmp}
          loading={loading && !overviewData}
          onSelectIpo={(ipo) => handleOpenDetails(ipo, 'overview')}
        />

        {/* 3. IPO CATEGORIES, SEARCH, FILTERS, AND DATA GRID */}
        <IpoCategoriesTabs
          ipos={ipos}
          watchlist={watchlist}
          onToggleWatchlist={stableToggleWatchlist}
          onOpenDetails={stableOpenDetails}
          onOpenGmpTrend={stableOpenGmp}
          onOpenStockChart={stableOpenChart}
          prefetchSurface="live-market"
        />
      </main>


      {/* EXTENDED IPO DETAILS MODAL (Requirement 4, 5, 6) */}
      {selectedIpoForDetail && (
        <IpoDetailModal
          symbol={selectedIpoForDetail.symbol}
          initialIpo={selectedIpoForDetail}
          isOpen={!!selectedIpoForDetail}
          onClose={() => setSelectedIpoForDetail(null)}
          onApplyWithPans={handleApplyWithPans}
          onAnalyzeAi={handleAnalyzeAi}
          initialTab={detailModalTab}
        />
      )}

      {/* DEDICATED GMP LIVE TREND MODAL */}
      {selectedIpoForGmp && (
        <div className="fixed inset-0 z-50 flex items-start justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-md overflow-y-auto">
          <div className="relative w-full max-w-3xl max-h-[92vh] flex flex-col rounded-2xl bg-surface border border-white/10 shadow-2xl overflow-hidden my-auto sm:my-4">
            <div className="p-4 sm:p-5 border-b border-white/10 flex items-center justify-between bg-slate-950/70">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-400">
                  <Flame className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-white leading-tight">
                    {selectedIpoForGmp.companyName} ({selectedIpoForGmp.symbol})
                  </h3>
                  <p className="text-xs text-slate-400">Grey Market Premium Real-Time Telemetry</p>
                </div>
              </div>
              <button
                onClick={() => setSelectedIpoForGmp(null)}
                className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex-1">
              <LiveGmpTrendChart
                symbol={selectedIpoForGmp.symbol}
                companyName={selectedIpoForGmp.companyName}
                baseGmp={selectedIpoForGmp.gmp ?? 0}
                issuePrice={selectedIpoForGmp.priceHigh || selectedIpoForGmp.priceLow || 0}
              />
            </div>
          </div>
        </div>
      )}

      {/* DEDICATED LIVE STOCK PRICE CHART MODAL */}
      {selectedIpoForStockChart && (
        <div className="fixed inset-0 z-50 flex items-start justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-md overflow-y-auto">
          <div className="relative w-full max-w-4xl max-h-[92vh] flex flex-col rounded-2xl bg-surface border border-white/10 shadow-2xl overflow-hidden my-auto sm:my-4">
            <div className="p-4 sm:p-5 border-b border-white/10 flex items-center justify-between bg-slate-950/70">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-purple-500/20 border border-purple-500/30 flex items-center justify-center text-purple-400">
                  <TrendingUp className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-white leading-tight">
                    {selectedIpoForStockChart.companyName} ({selectedIpoForStockChart.symbol})
                  </h3>
                  <p className="text-xs text-slate-400">
                    {getEffectiveIpoStatus(selectedIpoForStockChart) === 'listed'
                      ? 'Live Listed Market Feed • Real-Time NSE Exchange Feed'
                      : 'Primary Offering • Secondary Exchange Trading Commences on Listing Day'}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSelectedIpoForStockChart(null)}
                className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex-1">
              {getEffectiveIpoStatus(selectedIpoForStockChart) === 'listed' ? (
                <LiveStockPriceChart
                  symbol={selectedIpoForStockChart.symbol}
                  companyName={selectedIpoForStockChart.companyName}
                  initialPrice={
                    selectedIpoForStockChart.currentPrice ||
                    selectedIpoForStockChart.listingPrice ||
                    selectedIpoForStockChart.priceHigh ||
                    selectedIpoForStockChart.priceLow ||
                    100
                  }
                />
              ) : (
                <PreListingChart ipo={selectedIpoForStockChart} />
              )}
            </div>
          </div>
        </div>
      )}

      {/* MULTI-PAN BIDDING MODAL */}
      <MultiPanBiddingModal
        isOpen={isMultiApplyOpen}
        onClose={() => setIsMultiApplyOpen(false)}
        defaultSymbol={applyIpoData.symbol}
        defaultCompanyName={applyIpoData.companyName}
        defaultPrice={applyIpoData.price}
        defaultLotSize={applyIpoData.lotSize}
        onSuccess={() => {
          fetchMarketData(true);
        }}
      />
    </div>
  );
}
