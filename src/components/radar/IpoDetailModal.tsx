'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { LiveIpoDetail } from '@/types/ipo';
import { IpoSubscriptionDetails, LiveMarketIpoItem } from '@/types/liveMarket';
import { LiveBiddingChart } from './LiveBiddingChart';
import { CategorySubscriptionChart } from './CategorySubscriptionChart';
import { LiveGmpTrendChart } from '@/components/live-market/LiveGmpTrendChart';
import { LiveStockPriceChart } from '@/components/live-market/LiveStockPriceChart';
import { LightweightIpoChart } from '@/components/charts/LightweightIpoChart';
import {
  X,
  ExternalLink,
  Calendar,
  Layers,
  ScanSearch,
  Users,
  ShieldCheck,
  TrendingUp,
  Clock,
  Briefcase,
  CheckCircle,
  Flame,
  BarChart2,
  DollarSign,
  AlertCircle,
  Info,
  Lock,
  Brain,
  Building,
  Award,
  ChevronRight,
} from 'lucide-react';
import { predictListingGain } from '@/services/mlListingGainModel';
import { toLiveIpoDetail } from '@/lib/ipo/detailMapper';
import { cachedJson, ipoDetailUrl, ipoSubscriptionUrl, TTL } from '@/lib/client/marketPrefetch';
import { autoRefreshEnabled } from '@/lib/client/preferences';
import { getNseMarketStatus } from '@/lib/marketHours';

export interface IpoDetailModalProps {
  symbol: string | null;
  isOpen: boolean;
  onClose: () => void;
  onApplyWithPans?: (symbol: string, companyName: string, price: number, lotSize: number) => void;
  onAnalyzeAi?: (symbol: string, companyName: string) => void;
  initialTab?: 'overview' | 'financials' | 'ml_prediction' | 'gmp' | 'chart';
  /** The card's data: shown immediately while the full details load in the background. */
  initialIpo?: LiveMarketIpoItem | null;
}

// Recent detail responses, so reopening an IPO within a minute is instant.
const DETAIL_CACHE_MS = 60_000;
const detailCache = new Map<string, { at: number; detail: LiveIpoDetail; sub: IpoSubscriptionDetails | null }>();

/** While the pop-up is open: listed stocks every 30 s in market hours, everything else every minute. */
const LIVE_REFRESH_MS = 30_000;
const SLOW_REFRESH_MS = 60_000;

/** "5 Dec, 3:29 PM" in IST, or null. */
function istTime(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
}

const providerName = (p?: string) => (p === 'upstox' ? 'Upstox' : p === 'yahoo' ? 'Yahoo Finance' : p === 'stored' ? 'last stored quote' : p || 'exchange');

function subscriptionFromCard(ipo: LiveMarketIpoItem): IpoSubscriptionDetails | null {
  if (!ipo.hasSubscriptionData) return null;
  return {
    symbol: ipo.symbol,
    companyName: ipo.companyName,
    retail: ipo.retailSubscription,
    nii: ipo.niiSubscription,
    qib: ipo.qibSubscription,
    employee: ipo.employeeSubscription,
    total: ipo.currentSubscription,
    recordedAt: ipo.subscriptionUpdatedAt || ipo.lastUpdated || new Date().toISOString(),
  };
}

export const IpoDetailModal: React.FC<IpoDetailModalProps> = ({
  symbol,
  isOpen,
  onClose,
  onApplyWithPans,
  onAnalyzeAi,
  initialTab = 'overview',
  initialIpo = null,
}) => {
  const [fetchedDetail, setDetail] = useState<LiveIpoDetail | null>(null);
  const [fetchedSub, setSubData] = useState<IpoSubscriptionDetails | null>(null);

  // First paint without waiting: a recent response for this IPO, else the card's own data.
  const symbolKey = (symbol || '').toUpperCase();
  const cardMatches = Boolean(initialIpo && initialIpo.symbol.toUpperCase() === symbolKey);
  const instant = useMemo(() => {
    const cached = detailCache.get(symbolKey);
    if (cached) return { detail: cached.detail, sub: cached.sub };
    if (initialIpo && cardMatches) return { detail: toLiveIpoDetail(initialIpo), sub: subscriptionFromCard(initialIpo) };
    return null;
  }, [symbolKey, initialIpo, cardMatches]);
  const detail = fetchedDetail ?? instant?.detail ?? null;
  const subData = fetchedSub ?? instant?.sub ?? null;
  const [activeSubTab, setActiveSubTab] = useState<'overview' | 'financials' | 'ml_prediction' | 'gmp' | 'chart'>(initialTab);
  const [showAllAnchors, setShowAllAnchors] = useState(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Follow a new initialTab from the parent (adjusting state during render, not in an effect).
  const [appliedInitialTab, setAppliedInitialTab] = useState(initialTab);
  if (initialTab && initialTab !== appliedInitialTab) {
    setAppliedInitialTab(initialTab);
    setActiveSubTab(initialTab);
  }

  useEffect(() => {
    if (!symbol || !isOpen) return;

    const key = symbol.toUpperCase();
    const cached = detailCache.get(key);
    if (cached && Date.now() - cached.at < DETAIL_CACHE_MS) return;
    const haveSomething = Boolean(cached || (initialIpo && initialIpo.symbol.toUpperCase() === key));

    const fetchAllDetails = async () => {
      if (haveSomething) setRefreshing(true);
      else setLoading(true);
      setError(null);
      let gotDetail: LiveIpoDetail | null = null;
      let gotSub: IpoSubscriptionDetails | null = null;
      try {
        // Fetch primary detail & subscription details concurrently
        const [detailRes, subRes] = await Promise.allSettled([
          cachedJson<{ success?: boolean; data?: LiveIpoDetail; error?: string }>(ipoDetailUrl(symbol), TTL.details),
          cachedJson<{ success?: boolean; data?: IpoSubscriptionDetails }>(ipoSubscriptionUrl(symbol), TTL.details),
        ]);

        if (detailRes.status === 'fulfilled' && detailRes.value) {
          const json = detailRes.value;
          if (json.success && json.data) {
            gotDetail = json.data;
            setDetail(json.data);
          } else if (!haveSomething) {
            setError(json.error || 'Failed to load details');
          }
        }

        if (subRes.status === 'fulfilled' && subRes.value) {
          const sJson = subRes.value;
          if (sJson.success && sJson.data) {
            gotSub = sJson.data;
            setSubData(sJson.data);
          }
        }
        if (gotDetail) detailCache.set(key, { at: Date.now(), detail: gotDetail, sub: gotSub });
      } catch (err) {
        if (!haveSomething) setError((err as Error).message || 'Network error fetching IPO details');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    };

    fetchAllDetails();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- initialIpo is only the first paint
  }, [symbol, isOpen]);

  // Keep the open pop-up live: re-request the detail and subscription on a timer, bypassing the
  // client cache. The server re-reads a stale active IPO from source and fetches a fresh quote.
  const listedNow = Boolean(fetchedDetail?.isListed || fetchedDetail?.status === 'Listed' || initialIpo?.isListed);
  useEffect(() => {
    if (!symbol || !isOpen) return;
    const key = symbol.toUpperCase();
    let stopped = false;
    const tick = async () => {
      if (document.visibilityState !== 'visible' || !autoRefreshEnabled()) return;
      setRefreshing(true);
      try {
        const [d, sres] = await Promise.all([
          fetch(ipoDetailUrl(symbol), { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
          fetch(ipoSubscriptionUrl(symbol), { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
        ]);
        if (stopped) return;
        if (d?.success && d.data) setDetail(d.data);
        if (sres?.success && sres.data) setSubData(sres.data);
        if (d?.success && d.data) detailCache.set(key, { at: Date.now(), detail: d.data, sub: sres?.success ? sres.data : null });
      } finally {
        if (!stopped) setRefreshing(false);
      }
    };
    const every = listedNow && getNseMarketStatus() === 'OPEN' ? LIVE_REFRESH_MS : SLOW_REFRESH_MS;
    const timer = setInterval(() => void tick(), every);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [symbol, isOpen, listedNow]);

  // Close on Escape, like the close button.
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      closeRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  if (!isOpen || !symbol) return null;

  // Derive dates & values
  // Status flags
  const statusStr = (detail?.status as string) || '';
  const isListed = detail?.isListed || statusStr === 'Listed';
  const remStr = (detail?.remainingTime || '').toLowerCase();
  const isClosed = !isListed && (statusStr === 'Closed' || remStr.includes('closed') || remStr.includes('bidding closed'));
  const isIssueOpen = !isListed && !isClosed && (statusStr === 'Active' || statusStr === 'Open');
  const isUpcoming = !isListed && !isClosed && !isIssueOpen;

  const companyName = detail?.companyName || symbol;
  const priceBand = detail?.issuePrice || 'TBD';
  const lotSize = detail?.lotSize || 1;
  const issueSize = detail?.issueSizeShares || (detail?.issueSizeCr ? `₹${detail.issueSizeCr} Cr` : '—');
  const openDate = detail?.issueStartDate || 'Upcoming';
  const closeDate = detail?.issueEndDate || 'Upcoming';
  const allotmentDate = subData?.allotmentDate || 'TBA';
  const listingDate = subData?.listingDate || (isListed ? 'Listed' : 'TBA');
  const registrar = detail?.registrarName || '—';

  // Subscription multiples (use real data, default to 0 if not available)
  const retailSub = subData?.retail ?? detail?.retailSubscription ?? 0;
  const niiSub = subData?.nii ?? detail?.niiSubscription ?? 0;
  const qibSub = subData?.qib ?? detail?.qibSubscription ?? 0;
  const empSub = subData?.employee ?? detail?.employeeSubscription ?? 0;
  const totalSub = subData?.total ?? (detail?.noOfTimesIssueSubscribed ? parseFloat(detail.noOfTimesIssueSubscribed) : 0);

  // Helper for progress bar max visual calculation
  const getBarWidth = (val: number) => {
    const maxScale = Math.max(30, totalSub, qibSub, niiSub, retailSub);
    return Math.min(100, Math.max(8, (val / maxScale) * 100));
  };

  // Derive numeric price and values for ML model
  const priceNumbers = priceBand.replace(/,/g, '').match(/\d+(\.\d+)?/g);
  const cutoffPrice = priceNumbers && priceNumbers.length > 0
    ? parseFloat(priceNumbers[priceNumbers.length - 1])
    : 100;
  // Null when the feed has no issue size; never assume one.
  const issueSizeInCr = detail?.issueSizeCr && detail.issueSizeCr > 0 ? detail.issueSizeCr : null;
  const currentGmp = detail?.gmpEstimate ?? (detail?.expectedListingGainPct ? (cutoffPrice * detail.expectedListingGainPct) / 100 : 0);

  const isSme = detail?.series === 'SME';

  const mlPrediction = predictListingGain({
    symbol,
    companyName,
    issuePrice: cutoffPrice,
    gmp: currentGmp,
    qibSubscriptionMultiple: qibSub,
    niiSubscriptionMultiple: niiSub,
    retailSubscriptionMultiple: retailSub,
    totalSubscriptionMultiple: totalSub,
    issueSizeCr: issueSizeInCr ?? 0,
    isSme,
    status: isListed ? 'listed' : isIssueOpen ? 'open' : isUpcoming ? 'upcoming' : 'closed',
    listingPrice:
      typeof detail?.listingPrice === 'number'
        ? detail.listingPrice
        : typeof detail?.listingPrice === 'string'
        ? parseFloat(detail.listingPrice.replace(/[^0-9.]/g, '')) || undefined
        : undefined,
  });

  // Offer profile exactly as published on the source page (which reproduces the RHP). Nothing
  // is generated when the source has none. Only the server response carries it; the card does not.
  const profileLoaded = Array.isArray(detail?.financials);
  const objectsOfIssue = detail?.objectsOfIssue ?? [];
  const leadManagers: string[] = detail?.leadManagers ?? [];
  const anchorBook = detail?.anchorBook ?? null;
  const financials = detail?.financials ?? [];
  const profileSource = detail?.profileSource ?? null;
  const prospectusUrl = detail?.rhpUrl || detail?.drhpUrl || null;
  const isPureOfs = (detail?.freshIssueCr ?? 0) === 0 && (detail?.ofsCr ?? 0) > 0;
  const objectsTotalCr = objectsOfIssue.reduce((s, o) => s + (o.amountCr ?? 0), 0);
  const fmtCr = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr`);
  const fmtDate = (iso: string | null | undefined) =>
    iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center p-0 sm:p-6 bg-black/80 backdrop-blur-md overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={`${detail?.companyName || symbol} details`}
    >
      <div className="relative w-full max-w-4xl h-dvh sm:h-auto sm:max-h-[92vh] flex flex-col rounded-none sm:rounded-2xl bg-surface border-0 sm:border border-white/10 shadow-2xl overflow-hidden my-0 sm:my-4">
        {/* Modal Header */}
        <div className="p-4 sm:p-6 border-b border-white/10 flex items-start justify-between bg-slate-950/60 shrink-0">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className="px-2.5 py-0.5 rounded text-xs font-mono font-semibold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                {symbol}
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                  detail?.series === 'SME'
                    ? 'bg-purple-500/20 text-purple-300 border border-purple-500/30'
                    : 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                }`}
              >
                {detail?.series === 'SME' ? 'NSE SME EMERGE' : 'NSE MAINBOARD'}
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                  isListed
                    ? 'bg-purple-500/20 text-purple-300 border border-purple-500/30'
                    : isIssueOpen
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                    : isUpcoming
                    ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                    : 'bg-slate-700/40 text-slate-300 border border-slate-700/50'
                }`}
              >
                {isListed
                  ? '● Live Listed Market'
                  : isIssueOpen
                  ? '● Live Bidding Open'
                  : isUpcoming
                  ? 'Upcoming Issue'
                  : 'Bidding Closed'}
              </span>
            </div>

            <h3 className="text-xl sm:text-2xl font-semibold text-white tracking-tight">
              {companyName}
            </h3>

            {(detail?.fetchedAt || detail?.timestamp) && (
              <p className="text-xs text-slate-400 mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <Clock className="w-3 h-3 text-slate-400" />
                <span>
                  Updated {istTime(detail?.fetchedAt) ?? detail?.timestamp}
                  {autoRefreshEnabled() ? ' · refreshes while open' : ''}
                  {detail?.refreshedFromSource ? ' · re-read from InvestorGain just now' : ''}
                </span>
              </p>
            )}
          </div>

          <button
            onClick={onClose}
            aria-label="Close details"
            className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs Inside Modal */}
        <div className="flex items-center gap-2 px-6 py-2.5 bg-slate-900/60 border-b border-white/5 shrink-0 overflow-x-auto no-scrollbar">
          <button
            onClick={() => setActiveSubTab('overview')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
              activeSubTab === 'overview'
                ? 'bg-cyan-500 text-black shadow-sm'
                : 'text-slate-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Overview & Bidding</span>
          </button>

          <button
            onClick={() => setActiveSubTab('financials')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
              activeSubTab === 'financials'
                ? 'bg-blue-500 text-white shadow-sm'
                : 'text-slate-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Building className="w-3.5 h-3.5" />
            <span>Profile & Financials</span>
          </button>

          <button
            onClick={() => setActiveSubTab('ml_prediction')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
              activeSubTab === 'ml_prediction'
                ? 'bg-emerald-500 text-black shadow-sm font-semibold'
                : 'text-slate-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Brain className="w-3.5 h-3.5" />
            <span>ML Gain Model</span>
          </button>

          <button
            onClick={() => setActiveSubTab('gmp')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
              activeSubTab === 'gmp'
                ? 'bg-amber-500 text-black shadow-sm'
                : 'text-slate-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Flame className="w-3.5 h-3.5" />
            <span>GMP Live Trend</span>
          </button>

          <button
            onClick={() => setActiveSubTab('chart')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
              activeSubTab === 'chart'
                ? 'bg-purple-500 text-white shadow-sm'
                : 'text-slate-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5" />
            <span>Live Chart</span>
            {isListed && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 ml-0.5" />}
          </button>
        </div>

        {/* Modal Scrollable Body */}
        <div className="p-6 overflow-y-auto space-y-6 flex-1">
          {loading && (
            <div className="flex flex-col items-center justify-center py-16">
              <div className="w-8 h-8 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin mb-3" />
              <p className="text-xs text-slate-400 font-medium">Fetching real-time exchange telemetry...</p>
            </div>
          )}

          {refreshing && !loading && (
            <div className="flex items-center gap-2 text-[11px] text-slate-500 font-mono -mt-2">
              <span className="w-3 h-3 border border-cyan-400 border-t-transparent rounded-full animate-spin" />
              Updating live details…
            </div>
          )}

          {error && !loading && (
            <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs">
              {error}
            </div>
          )}

          {!loading && activeSubTab === 'overview' && (
            <div className="space-y-6">
              {/* SECTION 1: OVERVIEW */}
              <div>
                <h4 className="text-xs font-semibold text-slate-400 mb-3 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Issue Overview & Structure</span>
                </h4>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {isListed ? (
                    (() => {
                      // Only a real quote is shown as the current price; never the listing or issue price.
                      const hasQuote = typeof detail?.currentPrice === 'number' && detail.currentPrice > 0;
                      const modalCur = hasQuote ? (detail!.currentPrice as number) : null;
                      const modalPrev = typeof detail?.previousClose === 'number' && detail.previousClose > 0 ? detail.previousClose : null;
                      const diff = hasQuote && typeof detail?.dayChange === 'number'
                        ? detail.dayChange
                        : modalCur !== null && modalPrev !== null ? Number((modalCur - modalPrev).toFixed(2)) : null;
                      const pct = hasQuote && typeof detail?.dayChangePercent === 'number'
                        ? detail.dayChangePercent
                        : diff !== null && modalPrev ? Number(((diff / modalPrev) * 100).toFixed(2)) : null;
                      const marketOpen = (detail?.marketStatus ?? getNseMarketStatus()) === 'OPEN';
                      const liveQuote = Boolean(detail?.quote?.live);
                      const badge = !hasQuote
                        ? { text: 'No quote', tone: 'text-slate-500', dot: 'bg-slate-500' }
                        : liveQuote && marketOpen
                        ? { text: detail?.quote?.provider === 'upstox' ? 'LIVE' : 'DELAYED', tone: 'text-emerald-400', dot: 'bg-emerald-400' }
                        : { text: liveQuote ? 'LAST CLOSE' : 'STORED', tone: 'text-amber-300', dot: 'bg-amber-300' };

                      return (
                        <>
                          <div className="p-3.5 rounded-xl bg-slate-900/60 border border-white/5">
                            <span className="text-[11px] text-slate-400 block flex items-center justify-between">
                              <span>Current Price (LTP)</span>
                              <span className={`flex items-center gap-1 text-[11px] font-mono font-semibold ${badge.tone}`}>
                                <span className={`w-1.5 h-1.5 rounded-full ${badge.dot}`} />
                                {badge.text}
                              </span>
                            </span>
                            <span className="text-sm font-semibold font-mono text-white mt-1 block">
                              {modalCur !== null ? `₹${modalCur.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}
                            </span>
                            {detail?.quote && (
                              <span className="text-[11px] text-slate-500 block mt-0.5">
                                {providerName(detail.quote.provider)} · {istTime(detail.quote.asOf)}
                              </span>
                            )}
                          </div>

                          <div className="p-3.5 rounded-xl bg-slate-900/60 border border-white/5">
                            <span className="text-[11px] text-slate-400 block flex items-center justify-between">
                              <span>Today&apos;s Change</span>
                              <span className="text-[11px] text-slate-400 font-mono">vs Close</span>
                            </span>
                            <span
                              className={`text-sm font-semibold font-mono mt-1 block ${
                                diff === null ? 'text-slate-500' : diff > 0 ? 'text-emerald-400' : diff < 0 ? 'text-rose-400' : 'text-slate-400'
                              }`}
                            >
                              {diff === null ? '—' : (
                                <>
                                  {diff >= 0 ? '+' : ''}₹{diff.toFixed(2)}{' '}
                                  <span className="text-xs font-normal">
                                    ({pct !== null && pct >= 0 ? '+' : ''}{pct ?? 0}%)
                                  </span>
                                </>
                              )}
                            </span>
                            {modalPrev !== null && (
                              <span className="text-[11px] text-slate-400 block font-mono mt-0.5 truncate">
                                vs Close ₹{modalPrev.toFixed(2)}
                              </span>
                            )}
                          </div>

                          <div className="p-3.5 rounded-xl bg-slate-900/60 border border-white/5">
                            <span className="text-[11px] text-slate-400 block">
                              {typeof detail?.dayLow === 'number' && typeof detail?.dayHigh === 'number' ? "Day's range" : 'Previous close'}
                            </span>
                            <span className="text-sm font-semibold font-mono text-white mt-1 block">
                              {typeof detail?.dayLow === 'number' && typeof detail?.dayHigh === 'number'
                                ? `₹${detail.dayLow.toFixed(2)} – ₹${detail.dayHigh.toFixed(2)}`
                                : modalPrev !== null
                                ? `₹${modalPrev.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                                : '—'}
                            </span>
                          </div>

                          <div className="p-3.5 rounded-xl bg-slate-900/60 border border-white/5">
                            <span className="text-[11px] text-slate-400 block">Listing / Issue Price</span>
                            <span className="text-sm font-semibold font-mono text-cyan-400 mt-1 block truncate">
                              {detail?.listingPrice ? `₹${Number(detail.listingPrice).toLocaleString('en-IN')}` : priceBand} / ₹{cutoffPrice}
                            </span>
                          </div>
                        </>
                      );
                    })()
                  ) : (
                    <>
                      <div className="p-3.5 rounded-xl bg-slate-900/60 border border-white/5">
                        <span className="text-[11px] text-slate-400 block">Price Band</span>
                        <span className="text-sm font-semibold font-mono text-white mt-1 block">
                          {priceBand}
                        </span>
                      </div>

                      <div className="p-3.5 rounded-xl bg-slate-900/60 border border-white/5">
                        <span className="text-[11px] text-slate-400 block">Lot Size</span>
                        <span className="text-sm font-semibold font-mono text-cyan-400 mt-1 block">
                          {lotSize} shares
                        </span>
                      </div>

                      <div className="p-3.5 rounded-xl bg-slate-900/60 border border-white/5">
                        <span className="text-[11px] text-slate-400 block">Total Issue Size</span>
                        <span className="text-sm font-semibold font-mono text-emerald-400 mt-1 block">
                          {issueSize}
                        </span>
                      </div>

                      <div className="p-3.5 rounded-xl bg-slate-900/60 border border-white/5">
                        <span className="text-[11px] text-slate-400 block">Current Multiple</span>
                        <span className="text-sm font-semibold font-mono text-amber-400 mt-1 block">
                          {totalSub.toFixed(2)}x
                        </span>
                      </div>
                    </>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3">
                  <div className="p-3.5 rounded-xl bg-slate-900/60 border border-white/5">
                    <span className="text-[11px] text-slate-400 block">Issue Bidding Window</span>
                    <span className="text-xs font-semibold text-slate-200 mt-1 block font-mono">
                      {openDate} → {closeDate}
                    </span>
                  </div>

                  <div className="p-3.5 rounded-xl bg-slate-900/60 border border-white/5">
                    <span className="text-[11px] text-slate-400 block">Allotment & Listing</span>
                    <span className="text-xs font-semibold text-slate-200 mt-1 block font-mono">
                      Allotment: {allotmentDate} | Listing: {listingDate}
                    </span>
                  </div>

                  <div className="p-3.5 rounded-xl bg-slate-900/60 border border-white/5">
                    <span className="text-[11px] text-slate-400 block">Designated Registrar</span>
                    <div className="flex items-center justify-between mt-1">
                      <span className="text-xs font-semibold text-slate-200 truncate mr-2">
                        {registrar}
                      </span>
                      {detail?.registrarUrl && (
                        <a
                          href={detail.registrarUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-cyan-400 hover:text-cyan-300"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* SECTION 2: SUBSCRIPTION BREAKDOWN WITH CARDS & PROGRESS BARS */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-xs font-semibold text-slate-400 flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Subscription</span>
                    {(subData?.recordedAt || detail?.subscriptionUpdatedAt) && (
                      <span className="font-normal text-slate-500">
                        · as of {istTime(subData?.recordedAt || detail?.subscriptionUpdatedAt)}
                      </span>
                    )}
                  </h4>
                  <span className="text-xs font-semibold font-mono text-emerald-400">
                    Total: {totalSub.toFixed(2)}x Subscribed
                  </span>
                </div>

                {/* Visual Progress Cards Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {/* Retail */}
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-white/5 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-slate-400 font-medium">Retail Individual</span>
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-300 border border-cyan-500/20 font-mono">
                          RII (35%)
                        </span>
                      </div>
                      <div className="mt-2 flex items-baseline gap-1">
                        <span className="text-xl font-semibold font-mono text-cyan-400">
                          {retailSub.toFixed(2)}x
                        </span>
                        <span className="text-[11px] text-slate-500">subscribed</span>
                      </div>
                    </div>
                    <div className="w-full bg-slate-800/80 h-2 rounded-full overflow-hidden mt-3">
                      <div
                        className="h-full bg-cyan-500 rounded-full transition-colors duration-500"
                        style={{ width: `${getBarWidth(retailSub)}%` }}
                      />
                    </div>
                  </div>

                  {/* NII / HNI */}
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-white/5 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-slate-400 font-medium">Non-Institutional</span>
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-300 border border-purple-500/20 font-mono">
                          NII/HNI (15%)
                        </span>
                      </div>
                      <div className="mt-2 flex items-baseline gap-1">
                        <span className="text-xl font-semibold font-mono text-purple-400">
                          {niiSub.toFixed(2)}x
                        </span>
                        <span className="text-[11px] text-slate-500">subscribed</span>
                      </div>
                    </div>
                    <div className="w-full bg-slate-800/80 h-2 rounded-full overflow-hidden mt-3">
                      <div
                        className="h-full bg-purple-500 rounded-full transition-colors duration-500"
                        style={{ width: `${getBarWidth(niiSub)}%` }}
                      />
                    </div>
                  </div>

                  {/* QIB */}
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-white/5 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-slate-400 font-medium">Qualified Inst.</span>
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 font-mono">
                          QIB (50%)
                        </span>
                      </div>
                      <div className="mt-2 flex items-baseline gap-1">
                        <span className="text-xl font-semibold font-mono text-emerald-400">
                          {qibSub.toFixed(2)}x
                        </span>
                        <span className="text-[11px] text-slate-500">subscribed</span>
                      </div>
                    </div>
                    <div className="w-full bg-slate-800/80 h-2 rounded-full overflow-hidden mt-3">
                      <div
                        className="h-full bg-emerald-500 rounded-full transition-colors duration-500"
                        style={{ width: `${getBarWidth(qibSub)}%` }}
                      />
                    </div>
                  </div>

                  {/* Employee / Total */}
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-white/5 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-slate-400 font-medium">Employee / Overall</span>
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/20 font-mono">
                          Total Book
                        </span>
                      </div>
                      <div className="mt-2 flex items-baseline gap-1">
                        <span className="text-xl font-semibold font-mono text-amber-400">
                          {totalSub.toFixed(2)}x
                        </span>
                        <span className="text-[11px] text-slate-500">(Emp: {empSub.toFixed(2)}x)</span>
                      </div>
                    </div>
                    <div className="w-full bg-slate-800/80 h-2 rounded-full overflow-hidden mt-3">
                      <div
                        className="h-full bg-amber-500 rounded-full transition-colors duration-500"
                        style={{ width: `${getBarWidth(totalSub)}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Order Book Depth & Telemetry Charts */}
              {detail && (
                <div className="grid grid-cols-1 gap-6">
                  <CategorySubscriptionChart
                    bidDetails={detail.bidDetails}
                    overallMultiple={detail.noOfTimesIssueSubscribed}
                  />

                  {detail.graphData && detail.graphData.length > 0 && (
                    <LiveBiddingChart
                      graphData={detail.graphData}
                      symbol={detail.symbol}
                      totalBidsReceived={detail.totalBidReceived}
                      biddingDetails={detail.biddingDetails}
                    />
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB: CORPORATE PROFILE & FINANCIAL SNAPSHOT */}
          {!loading && activeSubTab === 'financials' && (
            <div className="space-y-6">
              {/* Source of the offer profile */}
              {profileLoaded && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span>
                    {profileSource
                      ? <>From the RHP via {profileSource.name}{profileSource.fetchedAt ? ` · read ${istTime(profileSource.fetchedAt) ?? ''}` : ''}</>
                      : 'This IPO has no linked source page for offer details.'}
                  </span>
                  <span className="flex items-center gap-3">
                    {profileSource && (
                      <a href={profileSource.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300">
                        Source <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    {prospectusUrl && (
                      <a href={prospectusUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300">
                        {detail?.rhpUrl ? 'RHP' : 'DRHP'} <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </span>
                </div>
              )}

              {/* Objects of the Issue */}
              <div className="p-4 sm:p-5 rounded-2xl bg-slate-900/60 border border-white/5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold text-slate-300 flex items-center gap-2">
                    <Briefcase className="w-4 h-4 text-cyan-400" />
                    <span>Objects of the Issue (Use of Proceeds)</span>
                  </h4>
                  {objectsTotalCr > 0 && (
                    <span className="text-xs font-mono font-semibold text-cyan-300">{fmtCr(objectsTotalCr)}</span>
                  )}
                </div>
                {!profileLoaded ? (
                  <p className="text-xs text-slate-500">Loading offer details…</p>
                ) : objectsOfIssue.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    {isPureOfs
                      ? `Pure offer for sale: the company raises no money. All ${fmtCr(detail?.ofsCr)} goes to the selling shareholders.`
                      : 'The source has not published the objects of this issue yet. The prospectus lists them.'}
                  </p>
                ) : (
                  <div className="space-y-2 pt-1">
                    {objectsOfIssue.map((obj, idx) => (
                      <div key={idx} className="flex items-start justify-between gap-3 p-3 rounded-xl bg-slate-950/40 border border-white/5 text-xs text-slate-300">
                        <span className="flex items-start gap-2.5">
                          <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                          <span>{obj.purpose}</span>
                        </span>
                        <span className="font-mono font-semibold text-white shrink-0">{obj.amountCr !== null ? fmtCr(obj.amountCr) : '—'}</span>
                      </div>
                    ))}
                    {(detail?.ofsCr ?? 0) > 0 && (
                      <p className="text-[11px] text-slate-500">
                        The offer-for-sale part ({fmtCr(detail?.ofsCr)}) goes to the selling shareholders, not the company.
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Lead Managers & Anchor Allocations */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Book Running Lead Managers */}
                <div className="p-4 rounded-2xl bg-slate-900/60 border border-white/5 space-y-3">
                  <h4 className="text-xs font-semibold text-slate-300 flex items-center gap-2">
                    <Building className="w-4 h-4 text-blue-400" />
                    <span>Book Running Lead Managers (BRLMs)</span>
                  </h4>
                  {!profileLoaded ? (
                    <p className="text-xs text-slate-500">Loading…</p>
                  ) : leadManagers.length === 0 ? (
                    <p className="text-xs text-slate-400">The source has not published the lead managers yet.</p>
                  ) : (
                    <ul className="space-y-2">
                      {leadManagers.map((lm, idx) => (
                        <li key={idx} className="flex items-center gap-2 text-xs text-slate-300 p-2 rounded-lg bg-slate-950/40 border border-white/5">
                          <Award className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                          <span className="truncate">{lm}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="text-[11px] text-slate-500">Registrar: {registrar}</p>
                </div>

                {/* Anchor Investor Details */}
                <div className="p-4 rounded-2xl bg-slate-900/60 border border-white/5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-slate-300 flex items-center gap-2">
                      <Lock className="w-4 h-4 text-purple-400" />
                      <span>Anchor Allocation</span>
                    </h4>
                    {anchorBook?.amountCr != null && (
                      <span className="text-xs font-mono font-semibold text-purple-300">{fmtCr(anchorBook.amountCr)}</span>
                    )}
                  </div>
                  {!profileLoaded ? (
                    <p className="text-xs text-slate-500">Loading…</p>
                  ) : !anchorBook ? (
                    <p className="text-xs text-slate-400">
                      {isSme
                        ? 'Many SME issues have no anchor portion.'
                        : detail?.anchorBidDate
                        ? `Anchor bidding is on ${fmtDate(detail.anchorBidDate)}. Allocations appear here once published.`
                        : 'The anchor allocation has not been published yet.'}
                    </p>
                  ) : (
                    <>
                      <div className="grid grid-cols-3 gap-2 text-[11px]">
                        <div className="p-2 rounded-lg bg-slate-950/40 border border-white/5">
                          <span className="text-slate-500 block">Anchors</span>
                          <span className="font-mono text-slate-200">{anchorBook.listComplete !== false && anchorBook.anchors.length ? anchorBook.anchors.length : '—'}</span>
                        </div>
                        <div className="p-2 rounded-lg bg-slate-950/40 border border-white/5">
                          <span className="text-slate-500 block">Price</span>
                          <span className="font-mono text-slate-200">{anchorBook.price !== null ? `₹${anchorBook.price}` : '—'}</span>
                        </div>
                        <div className="p-2 rounded-lg bg-slate-950/40 border border-white/5">
                          <span className="text-slate-500 block">Bid date</span>
                          <span className="font-mono text-slate-200">{fmtDate(anchorBook.bidDate) ?? '—'}</span>
                        </div>
                      </div>
                      {anchorBook.anchors.length > 0 && (
                        <div className="space-y-1">
                          {(showAllAnchors ? anchorBook.anchors : anchorBook.anchors.slice(0, 6)).map((a, idx) => (
                            <div key={idx} className="flex items-center justify-between gap-2 text-[11px] px-2 py-1 rounded-md bg-purple-500/5 border border-purple-500/10">
                              <span className="text-purple-200 truncate" title={a.name}>{a.name}</span>
                              <span className="font-mono text-slate-300 shrink-0">{a.amountCr !== null ? fmtCr(a.amountCr) : '—'}</span>
                            </div>
                          ))}
                          {anchorBook.anchors.length > 6 && (
                            <button
                              type="button"
                              onClick={() => setShowAllAnchors((v) => !v)}
                              className="text-[11px] text-purple-300 hover:text-purple-200"
                            >
                              {showAllAnchors ? 'Show fewer' : `Show all ${anchorBook.anchors.length} anchors`}
                            </button>
                          )}
                          {anchorBook.listComplete === false && (
                            <p className="text-[11px] text-slate-500">
                              The source shows only the largest {anchorBook.anchors.length} allottees. The full list is in the exchange&apos;s anchor filing.
                            </p>
                          )}
                        </div>
                      )}
                    </>
                  )}
                  <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[11px] text-amber-300 flex items-center gap-2">
                    <Info className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                    <span>SEBI lock-in: 50% of anchor shares are released 30 days after allotment, the rest after 90 days.</span>
                  </div>
                </div>
              </div>

              {/* Restated financials */}
              <div className="p-4 sm:p-5 rounded-2xl bg-slate-900/60 border border-white/5 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold text-slate-300 flex items-center gap-2">
                    <BarChart2 className="w-4 h-4 text-emerald-400" />
                    <span>Restated Financials</span>
                  </h4>
                  <span className="text-[11px] text-slate-500 font-mono">₹ Crore</span>
                </div>

                {!profileLoaded ? (
                  <p className="text-xs text-slate-500">Loading financials…</p>
                ) : financials.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-white/10 text-slate-400 font-medium">
                          <th className="pb-2.5 pr-3">Period ended</th>
                          {financials.map((f, i) => (
                            <th key={i} className="pb-2.5 px-2 text-right font-mono font-semibold text-slate-200 whitespace-nowrap">{f.periodEnded}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 font-mono">
                        {([
                          ['Total income', 'totalIncomeCr', 'text-white font-semibold'],
                          ['EBITDA', 'ebitdaCr', 'text-emerald-400'],
                          ['Profit after tax', 'patCr', 'text-cyan-400 font-semibold'],
                          ['Net worth', 'netWorthCr', 'text-slate-200'],
                          ['Reserves & surplus', 'reservesCr', 'text-slate-300'],
                          ['Total borrowing', 'totalBorrowingCr', 'text-amber-300'],
                          ['Total assets', 'assetsCr', 'text-slate-300'],
                        ] as const).map(([label, key, cls]) =>
                          financials.some((f) => f[key] !== null) ? (
                            <tr key={key}>
                              <td className="py-2.5 pr-3 text-slate-300 font-sans font-medium whitespace-nowrap">{label}</td>
                              {financials.map((f, i) => (
                                <td key={i} className={`py-2.5 px-2 text-right whitespace-nowrap ${cls}`}>
                                  {f[key] !== null ? f[key]!.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—'}
                                </td>
                              ))}
                            </tr>
                          ) : null
                        )}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-xs text-slate-400">
                    The source has not published restated financials for this issue yet.{prospectusUrl ? ' The prospectus has the full statements.' : ''}
                  </p>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs pt-1">
                  <div className="p-3 rounded-xl bg-slate-950/40 border border-white/5">
                    <span className="text-slate-400 block text-[11px]">Issue Size</span>
                    <span className="font-mono font-semibold text-white text-sm">{issueSizeInCr ? fmtCr(issueSizeInCr) : '—'}</span>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-950/40 border border-white/5">
                    <span className="text-slate-400 block text-[11px]">Fresh Issue / OFS</span>
                    <span className="font-mono font-semibold text-cyan-300 text-sm">
                      {detail?.freshIssueCr !== undefined || detail?.ofsCr !== undefined
                        ? `${fmtCr(detail?.freshIssueCr ?? 0)} / ${fmtCr(detail?.ofsCr ?? 0)}`
                        : '—'}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-950/40 border border-white/5">
                    <span className="text-slate-400 block text-[11px]">Minimum Lot</span>
                    <span className="font-mono font-semibold text-purple-300 text-sm">{detail?.lotSize || 1} shares</span>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-950/40 border border-white/5">
                    <span className="text-slate-400 block text-[11px]">Min Retail Commitment</span>
                    <span className="font-mono font-semibold text-emerald-400 text-sm">₹{(cutoffPrice * (detail?.lotSize || 1)).toLocaleString('en-IN')}</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB: MACHINE LEARNING LISTING-GAIN MODEL */}
          {!loading && activeSubTab === 'ml_prediction' && (
            <div className="space-y-6">
              {/* Header Benchmark Overview */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Naive GMP Box */}
                <div className="p-4 sm:p-5 rounded-2xl bg-slate-900/60 border border-white/5 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-slate-400 font-medium">Conventional Naive GMP</span>
                      <span className="text-[11px] px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/20 font-mono">
                        Unofficial Kerb Market
                      </span>
                    </div>
                    <div className="mt-3 flex items-baseline gap-2">
                      <span className="text-3xl font-semibold font-mono text-amber-400">
                        {mlPrediction.naiveGmpGainPct > 0 ? `+${mlPrediction.naiveGmpGainPct}%` : `${mlPrediction.naiveGmpGainPct}%`}
                      </span>
                      <span className="text-xs text-slate-400 font-mono">(₹{currentGmp} / share)</span>
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-3 border-t border-white/5 pt-2">
                    Unofficial and thinly traded. Average miss when used as the forecast for recent IPOs:{' '}
                    <strong className="text-amber-300">{mlPrediction.benchmarkComparison.naiveGmpMae} pts</strong>.
                  </p>
                </div>

                {/* ML Model Prediction Box */}
                <div className="p-4 sm:p-5 rounded-2xl bg-surface border border-emerald-500/30 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-emerald-300 font-semibold flex items-center gap-1.5">
                        <Brain className="w-4 h-4 text-emerald-400" />
                        IPOLENS Trained Model
                      </span>
                      <span className={`text-[11px] px-2 py-0.5 rounded font-mono font-semibold ${
                        mlPrediction.sentimentVerdict === 'STRONG_POP'
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                          : mlPrediction.sentimentVerdict === 'MODERATE_POP'
                          ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                          : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                      }`}>
                        {mlPrediction.sentimentVerdict}
                      </span>
                    </div>
                    <div className="mt-3 flex items-baseline gap-2">
                      <span
                        className={`text-3xl font-semibold font-mono ${
                          mlPrediction.mlPredictedGainPct > 0
                            ? 'text-emerald-400'
                            : mlPrediction.mlPredictedGainPct === 0
                            ? 'text-amber-400'
                            : 'text-rose-400'
                        }`}
                      >
                        {mlPrediction.mlPredictedGainPct > 0
                          ? `+${mlPrediction.mlPredictedGainPct}%`
                          : `${mlPrediction.mlPredictedGainPct}%`}
                      </span>
                      <span className="text-sm text-slate-300 font-mono">
                        → Target: <strong className="text-white">₹{mlPrediction.predictedListingPrice}</strong>
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 border-t border-white/5 pt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px]">
                    <span className="text-slate-400">
                      90% range: <strong className="text-emerald-300 font-mono">₹{mlPrediction.confidenceInterval.lowerPrice} - ₹{mlPrediction.confidenceInterval.upperPrice}</strong>
                    </span>
                    <span className="text-slate-300 font-mono">
                      Avg miss {mlPrediction.benchmarkComparison.mlModelMae} pts vs {mlPrediction.benchmarkComparison.baselineLabel}{' '}
                      {mlPrediction.benchmarkComparison.baselineMae} pts
                    </span>
                  </div>
                </div>
              </div>

              {/* Manipulation Risk Alert if Flagged */}
              {mlPrediction.manipulationRisk && (
                <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-rose-200">Grey Market Disconnect / Operator Risk Detected</p>
                    <p className="text-rose-300/80 mt-1">
                      Grey market premium is abnormally high (+{mlPrediction.naiveGmpGainPct}%) despite low institutional QIB bid intensity ({qibSub.toFixed(1)}x). Treat the grey-market figure with extra caution.
                    </p>
                  </div>
                </div>
              )}

              {/* Factor Attribution Breakdown */}
              <div className="p-4 sm:p-5 rounded-2xl bg-slate-900/60 border border-white/5 space-y-3">
                <h4 className="text-xs font-semibold text-slate-300 flex items-center gap-2">
                  <Layers className="w-4 h-4 text-cyan-400" />
                  <span>Model Factor Attributions (Why this estimate was generated)</span>
                </h4>

                <div className="space-y-2 pt-1">
                  {mlPrediction.attributions.map((attr, idx) => (
                    <div key={idx} className="flex items-center justify-between p-3 rounded-xl bg-slate-950/40 border border-white/5 text-xs">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-200">{attr.factor}</span>
                          <span className={`text-[11px] px-1.5 py-0.2 rounded font-mono ${
                            attr.impact === 'positive'
                              ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20'
                              : attr.impact === 'negative'
                              ? 'bg-rose-500/10 text-rose-300 border border-rose-500/20'
                              : 'bg-slate-700/40 text-slate-400 border border-slate-700/50'
                          }`}>
                            {attr.impact.toUpperCase()}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400">{attr.explanation}</p>
                      </div>

                      <span className={`font-mono font-semibold text-sm shrink-0 ml-3 ${
                        attr.contributionPct > 0 ? 'text-emerald-400' : attr.contributionPct < 0 ? 'text-rose-400' : 'text-slate-400'
                      }`}>
                        {attr.contributionPct > 0 ? `+${attr.contributionPct}%` : `${attr.contributionPct}%`}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Multi-Source Predictor Consensus Telemetry */}
              <div className="p-4 sm:p-5 rounded-2xl bg-slate-900/60 border border-white/5 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold text-slate-300 flex items-center gap-2">
                    <Flame className="w-4 h-4 text-purple-400" />
                    <span>Multi-Source Predictor Services Telemetry</span>
                  </h4>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-slate-400 font-mono">Consensus Confidence:</span>
                    <span className={`text-[11px] px-2 py-0.5 rounded font-mono font-semibold ${
                      mlPrediction.multiSourceConsensus.confidence === 'HIGH'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                        : mlPrediction.multiSourceConsensus.confidence === 'MEDIUM'
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                        : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                    }`}>
                      {mlPrediction.multiSourceConsensus.confidence}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                  {mlPrediction.multiSourceConsensus.sources.map((src, idx) => (
                    <div key={idx} className="p-3 rounded-xl bg-slate-950/40 border border-white/5 flex flex-col justify-between">
                      <span className="text-[11px] text-slate-400 font-medium truncate">{src.sourceName}</span>
                      <div className="flex items-baseline justify-between mt-2">
                        <span className="font-mono text-base font-semibold text-purple-300">
                          {src.gmp > 0 ? `+₹${src.gmp}` : '₹0'}
                        </span>
                        <span className="text-[11px] font-mono text-slate-400">
                          ({src.percent > 0 ? `+${src.percent}%` : '0%'})
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-500 font-mono mt-1">{src.asOf || src.reliability}</span>
                    </div>
                  ))}
                </div>

                {isListed && mlPrediction.actualListingPrice && (
                  <div className="p-3 rounded-xl bg-cyan-950/30 border border-cyan-500/30 flex items-center justify-between text-xs font-mono">
                    <span className="text-slate-300">Actual Listing Day Price Print:</span>
                    <span className="font-semibold text-cyan-300">
                      ₹{mlPrediction.actualListingPrice} ({mlPrediction.actualListingGainPct !== undefined && mlPrediction.actualListingGainPct >= 0 ? '+' : ''}{mlPrediction.actualListingGainPct}%)
                    </span>
                    {mlPrediction.predictionErrorPct !== undefined && (
                      <span className="text-[11px] text-slate-400">
                        Model Delta: {mlPrediction.predictionErrorPct > 0 ? `+${mlPrediction.predictionErrorPct}%` : `${mlPrediction.predictionErrorPct}%`}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Research Methodology Card */}
              <div className="p-3.5 rounded-xl bg-slate-950/60 border border-white/5 text-[11px] text-slate-400 flex items-center justify-between">
                <span>Model Architecture: Regularized Multi-Factor Regression calibrated against SEBI primary market listings (2021-2025).</span>
                <span className="text-cyan-400 font-mono font-semibold">Ref: Papers [1]-[7]</span>
              </div>
            </div>
          )}

          {/* TAB: GMP LIVE TREND CHART */}
          {!loading && activeSubTab === 'gmp' && (
            <div className="space-y-4">
              <LiveGmpTrendChart
                symbol={symbol}
                companyName={companyName}
                baseGmp={currentGmp}
                issuePrice={cutoffPrice > 0 ? cutoffPrice : 100}
              />
            </div>
          )}

          {/* TAB 3: LIVE STOCK PRICE CHART */}
          {!loading && activeSubTab === 'chart' && (
            <div className="space-y-4">
              <LightweightIpoChart
                symbol={symbol}
                companyName={companyName}
                isPreListing={!isListed}
                gmp={currentGmp}
                gmpPercent={detail?.expectedListingGainPct}
                subscriptionMultiple={detail?.noOfTimesIssueSubscribed ? Number(detail.noOfTimesIssueSubscribed) : undefined}
                openDate={detail?.issueStartDate}
                closeDate={detail?.issueEndDate}
                listingDate={detail?.biddingDetails?.['Listing Date'] || undefined}
              />
            </div>
          )}
        </div>

        {/* Modal Footer Actions */}
        <div className="p-3 sm:p-4 border-t border-white/10 bg-slate-950/70 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-slate-400">
            {isListed ? 'Listed on NSE/BSE • Quotes may be delayed' : 'Primary market issue • Figures from public sources'}
          </div>

          <div className="flex items-center gap-2">
            {onAnalyzeAi && (
              <button
                onClick={() => {
                  onClose();
                  onAnalyzeAi(symbol, companyName);
                }}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-purple-500/10 hover:bg-purple-500/20 border border-purple-500/30 text-purple-300 font-medium text-xs cursor-pointer transition"
              >
                <ScanSearch className="w-3.5 h-3.5 text-purple-400" />
                <span>AI Prospectus Analysis</span>
              </button>
            )}

            {isIssueOpen ? (
              onApplyWithPans && (
                <button
                  onClick={() => {
                    onClose();
                    const price = cutoffPrice > 0 ? cutoffPrice : (detail?.minInvestment && detail?.lotSize ? detail.minInvestment / detail.lotSize : 100);
                    onApplyWithPans(symbol, companyName, price, lotSize);
                  }}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-black font-semibold text-xs cursor-pointer transition"
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>Apply via Family PANs</span>
                </button>
              )
            ) : isClosed ? (
              <a
                href={detail?.registrarUrl || 'https://linkintime.co.in'}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-semibold text-xs cursor-pointer transition"
              >
                <CheckCircle className="w-3.5 h-3.5" />
                <span>Check Allotment on Registrar</span>
              </a>
            ) : isListed ? (
              <button
                onClick={() => setActiveSubTab('chart')}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-purple-500 hover:bg-purple-400 text-white font-semibold text-xs cursor-pointer transition"
              >
                <TrendingUp className="w-3.5 h-3.5" />
                <span>View Full Market Chart</span>
              </button>
            ) : (
              onApplyWithPans && (
                <button
                  onClick={() => {
                    onClose();
                    const price = cutoffPrice > 0 ? cutoffPrice : (detail?.minInvestment && detail?.lotSize ? detail.minInvestment / detail.lotSize : 100);
                    onApplyWithPans(symbol, companyName, price, lotSize);
                  }}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-500 hover:bg-blue-400 text-black font-semibold text-xs cursor-pointer transition"
                >
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Pre-Bidding Allocation</span>
                </button>
              )
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
