'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useStableCallback } from '@/hooks/useStableCallback';
import { autoRefreshEnabled } from '@/lib/client/preferences';
import { getNseMarketStatus } from '@/lib/marketHours';
import { useLiveIpoQuotes } from '@/hooks/useLiveIpoQuotes';
import { LiveIpoSummary } from '@/types/ipo';
import { IpoDedupeIndex, isFalseOrDemoSymbol, isSameIpo } from '@/lib/utils/ipoDeduplication';
import { ipoDataNotice, type IpoCategoryResponseMeta } from '@/lib/utils/ipoDataNotice';
import {
  LiveMarketIpoItem,
  LiveMarketOverviewResponse,
  MarketAlertItem,
} from '@/types/liveMarket';
import { LiveMarketHeader } from '@/components/live-market/LiveMarketHeader';
import { IpoMarketOverview } from '@/components/live-market/IpoMarketOverview';
import { IpoCategoriesTabs, computeLiveMarketOverview } from '@/components/live-market/IpoCategoriesTabs';
import { IpoDetailModal } from './IpoDetailModal';
import { LiveGmpTrendChart } from '@/components/live-market/LiveGmpTrendChart';
import { LiveStockPriceChart } from '@/components/live-market/LiveStockPriceChart';
import { NseLiveChart } from '@/components/nse-live-chart';
import { PreListingChart } from '@/components/live-market/PreListingChart';
import {
  X,
  TrendingUp,
  Flame,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';

interface LiveIpoRadarProps {
  onApplyWithPans: (symbol: string, companyName: string, price: number, lotSize: number) => void;
  onAnalyzeAi: (symbol: string, companyName: string) => void;
  onIposLoaded?: (count: number) => void;
}

export const LiveIpoRadar: React.FC<LiveIpoRadarProps> = ({
  onApplyWithPans,
  onAnalyzeAi,
  onIposLoaded,
}) => {
  const notifyIposLoaded = useStableCallback((count: number) => {
    onIposLoaded?.(count);
  });

  // Live Market State
  const [overviewData, setOverviewData] = useState<LiveMarketOverviewResponse | null>(null);
  const [ipos, setIpos] = useState<LiveMarketIpoItem[]>([]);
  const [watchlist, setWatchlist] = useState<string[]>([]);
  // Live prices for listed IPOs: refresh cards in place.
  useLiveIpoQuotes(ipos, setIpos, watchlist);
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

  // Fetch initial and updated live market telemetry
  const fetchMarketData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setIsRefreshing(true);
    setErrorNotice(null);

    let fallbackOpenCount: number | null = null;
    let notifiedCount = false;

    try {
      // Fetch overview, watchlist, and all category feeds concurrently instead of waiting sequentially.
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
          if (json.overview) {
            fallbackOpenCount = json.overview.openCount || 0;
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
        if (oJson.success && Array.isArray(oJson.data)) {
          allItems.push(...oJson.data);
          if (fallbackOpenCount === null) {
            fallbackOpenCount = oJson.data.length;
          }
        }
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

      // Multi-key deduplication and false-symbol purge across all market streams
      const deduplicated: LiveMarketIpoItem[] = [];
      const dedupeIndex = new IpoDedupeIndex();
      allItems.forEach((item) => {
        if (!item || !item.symbol || isFalseOrDemoSymbol(item.symbol)) return;

        const existingIndex = dedupeIndex.findMatch(item.symbol, item.companyName);

        if (existingIndex === -1) {
          const idx = deduplicated.length;
          deduplicated.push(item);
          dedupeIndex.add(idx, item.symbol, item.companyName);
        } else {
          const existing = deduplicated[existingIndex];
          const isIncomingListed = item.status === 'Listed' || item.isListed || (typeof item.currentPrice === 'number' && item.currentPrice > 0);
          const isExistingListed = existing.status === 'Listed' || existing.isListed || (typeof existing.currentPrice === 'number' && existing.currentPrice > 0);

          if (isIncomingListed) {
            deduplicated[existingIndex] = {
              ...existing,
              ...item,
              status: 'Listed',
              isListed: true,
              currentPrice: item.currentPrice ?? existing.currentPrice,
              previousClose: item.previousClose ?? existing.previousClose,
              dayChange: item.dayChange ?? existing.dayChange,
              dayChangePercent: item.dayChangePercent ?? existing.dayChangePercent,
              volume: item.volume ?? existing.volume,
            };
          } else if (isExistingListed) {
            deduplicated[existingIndex] = {
              ...item,
              ...existing,
              status: 'Listed',
              isListed: true,
              currentPrice: existing.currentPrice,
              previousClose: existing.previousClose,
              dayChange: existing.dayChange,
              dayChangePercent: existing.dayChangePercent,
              volume: existing.volume,
            };
          } else {
            deduplicated[existingIndex] = { ...existing, ...item };
          }
          dedupeIndex.add(existingIndex, deduplicated[existingIndex].symbol, deduplicated[existingIndex].companyName);
        }
      });
      setIpos(deduplicated);
      if (deduplicated.length > 0) {
        notifyIposLoaded(computeLiveMarketOverview(deduplicated).openCount);
        notifiedCount = true;
      } else if (fallbackOpenCount !== null) {
        notifyIposLoaded(fallbackOpenCount);
        notifiedCount = true;
      }

      // Load watchlist
      if (watchlistRes.status === 'fulfilled') {
        const wJson = await watchlistRes.value.json();
        if (wJson.success && Array.isArray(wJson.symbols)) {
          setWatchlist(wJson.symbols);
        }
      }
    } catch (err) {
      if (!notifiedCount && fallbackOpenCount !== null) {
        notifyIposLoaded(fallbackOpenCount);
      }
      console.error('Error fetching live market telemetry:', err);
      setErrorNotice('Live market connection interrupted. Displaying most recent available cache.');
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  }, [notifyIposLoaded]);

  // Initial load & periodic background refresh (every 60s when visible; live ticks arrive over SSE)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads server data / subscribes to the live stream when mounted; state is set by that external work
    fetchMarketData();

    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!autoRefreshEnabled()) return; // Settings > Market data
      fetchMarketData(true);
    }, 60_000);

    return () => clearInterval(interval);
  }, [fetchMarketData]);

  // Real-time live SSE stream listener for listed ticks and subscription updates
  useEffect(() => {
    let eventSource: EventSource | null = null;
    try {
      eventSource = new EventSource('/api/market/stream');
      eventSource.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data);
          if (parsed.type === 'TICK' && parsed.symbol && parsed.ltp) {
            const symUpper = parsed.symbol.toUpperCase();
            setIpos((prev) => {
              let changed = false;
              const next = prev.map((item) => {
                if (item.symbol.toUpperCase() !== symUpper) return item;
                const prevClose = parsed.previousClose ?? item.previousClose;
                const calculatedChange = parsed.change ?? (prevClose ? Number((parsed.ltp - prevClose).toFixed(2)) : item.dayChange);
                const calculatedPercent = parsed.changePercent ?? (prevClose && prevClose > 0 ? Number(((calculatedChange / prevClose) * 100).toFixed(2)) : item.dayChangePercent);
                const nextVol = parsed.volume || item.volume;
                if (
                  item.currentPrice === parsed.ltp &&
                  item.previousClose === prevClose &&
                  item.dayChange === calculatedChange &&
                  item.dayChangePercent === calculatedPercent &&
                  item.volume === nextVol
                ) {
                  return item;
                }
                changed = true;
                return {
                  ...item,
                  currentPrice: parsed.ltp,
                  previousClose: prevClose,
                  dayChange: calculatedChange,
                  dayChangePercent: calculatedPercent,
                  volume: nextVol,
                };
              });
              return changed ? next : prev;
            });
          } else if (parsed.type === 'SUBSCRIPTION_UPDATE' && parsed.symbol) {
            const symUpper = parsed.symbol.toUpperCase();
            setIpos((prev) => {
              let changed = false;
              const next = prev.map((item) => {
                if (item.symbol.toUpperCase() !== symUpper) return item;
                changed = true;
                return {
                  ...item,
                  currentSubscription: parsed.currentSubscription,
                  qibSubscription: parsed.qib,
                  niiSubscription: parsed.nii,
                  retailSubscription: parsed.retail,
                };
              });
              return changed ? next : prev;
            });
          }
        } catch {
          // ignore keepalive pings
        }
      };
    } catch (err) {
      console.warn('Live SSE stream connection warning:', err);
    }

    return () => {
      if (eventSource) eventSource.close();
    };
  }, []);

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

  const resolvedStockChartIpo = selectedIpoForStockChart
    ? (ipos.find(
        (item) =>
          (selectedIpoForStockChart.id && item.id === selectedIpoForStockChart.id) ||
          isSameIpo(
            item.symbol,
            item.companyName,
            selectedIpoForStockChart.symbol,
            selectedIpoForStockChart.companyName
          )
      ) ?? selectedIpoForStockChart)
    : null;


  // Stable handlers so the memoized card list does not re-render when a modal opens.
  const stableToggleWatchlist = useStableCallback(handleToggleWatchlist);
  const stableOpenDetails = useStableCallback((ipo: LiveMarketIpoItem) => handleOpenDetails(ipo, 'overview'));
  const stableOpenGmp = useStableCallback((ipo: LiveMarketIpoItem) => setSelectedIpoForGmp(ipo));
  const stableOpenChart = useStableCallback((ipo: LiveMarketIpoItem) => setSelectedIpoForStockChart(ipo));
  const stableAnalyzeAi = useStableCallback((symbol: string, companyName: string) => onAnalyzeAi(symbol, companyName));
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

  useEffect(() => {
    if (ipos.length > 0) {
      notifyIposLoaded(liveOverview.openCount);
    }
  }, [ipos.length, liveOverview.openCount, notifyIposLoaded]);

  return (
    <div className="space-y-6">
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

      {/* 1. LIVE MARKET HEADER TELEMETRY */}
      <LiveMarketHeader
        marketStatus={overviewData?.marketStatus || getNseMarketStatus()}
        lastUpdated={liveLastUpdated}
        isRefreshing={isRefreshing}
        connectionStatus={overviewData?.connectionStatus || (overviewData?.isMock ? 'DEMO' : 'LIVE')}
        isMock={overviewData?.isMock ?? false}
        alerts={alerts}
        onRefresh={() => fetchMarketData(false)}
      />

      {/* 2. IPO MARKET OVERVIEW SUMMARY CARDS */}
      <IpoMarketOverview
        overview={ipos.length > 0 ? liveOverview : overviewData?.overview}
        topGainer={liveOverview.topGainer ?? overviewData?.topGainer}
        topSubscribed={liveOverview.topSubscribed ?? overviewData?.topSubscribed}
        topGmp={liveOverview.topGmp ?? overviewData?.topGmp}
        data={overviewData}
        loading={loading && !overviewData}
        onSelectIpo={(ipo) => handleOpenDetails(ipo, 'overview')}
      />

      {/* 3. IPO CATEGORIES (Upcoming, Open, Closed, Listed), SEARCH, FILTERS, WATCHLIST */}
      <IpoCategoriesTabs
        ipos={ipos}
        watchlist={watchlist}
        onToggleWatchlist={stableToggleWatchlist}
        onOpenDetails={stableOpenDetails}
        onOpenGmpTrend={stableOpenGmp}
        onOpenStockChart={stableOpenChart}
        onAnalyzeAi={stableAnalyzeAi}
      />

      {/* EXTENDED IPO DETAILS MODAL (Overview, Subscription progress bars, embedded GMP & Stock Charts) */}
      {selectedIpoForDetail && (
        <IpoDetailModal
          symbol={selectedIpoForDetail.symbol}
          initialIpo={selectedIpoForDetail}
          isOpen={!!selectedIpoForDetail}
          onClose={() => setSelectedIpoForDetail(null)}
          onApplyWithPans={onApplyWithPans}
          onAnalyzeAi={onAnalyzeAi}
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
                issuePrice={selectedIpoForGmp.priceHigh || selectedIpoForGmp.priceLow || 100}
              />
            </div>
          </div>
        </div>
      )}

      {/* DEDICATED LIVE STOCK PRICE CHART MODAL */}
      {resolvedStockChartIpo && (
        <div className="fixed inset-0 z-50 flex items-start justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-md overflow-y-auto">
          <div className="relative w-full max-w-4xl max-h-[92vh] flex flex-col rounded-2xl bg-surface border border-white/10 shadow-2xl overflow-hidden my-auto sm:my-4">
            <div className="p-4 sm:p-5 border-b border-white/10 flex items-center justify-between bg-slate-950/70">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-purple-500/20 border border-purple-500/30 flex items-center justify-center text-purple-400">
                  <TrendingUp className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-white leading-tight">
                    {resolvedStockChartIpo.companyName} ({resolvedStockChartIpo.symbol})
                  </h3>
                  <p className="text-xs text-slate-400">
                    {resolvedStockChartIpo.isListed || resolvedStockChartIpo.status === 'Listed'
                      ? 'Live Listed Market Feed • Real-Time NSE Exchange Feed'
                      : 'Pre-Listing IPO • Exchange Candlesticks Begin on Listing Day'}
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
              {resolvedStockChartIpo.isListed || resolvedStockChartIpo.status === 'Listed' ? (
                <NseLiveChart
                  instrumentKey={resolvedStockChartIpo.symbol}
                  symbol={resolvedStockChartIpo.symbol}
                  companyName={resolvedStockChartIpo.companyName}
                  initialPrice={
                    resolvedStockChartIpo.currentPrice ||
                    resolvedStockChartIpo.listingPrice ||
                    resolvedStockChartIpo.priceHigh ||
                    resolvedStockChartIpo.priceLow ||
                    100
                  }
                />
              ) : (
                <PreListingChart ipo={resolvedStockChartIpo} />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
