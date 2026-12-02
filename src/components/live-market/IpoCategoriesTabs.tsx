'use client';

import React, { useState, useMemo } from 'react';
import Link from 'next/link';
import { isInAllotmentWindow, todayInIst } from '@/lib/allotmentWindow';
import {
  LiveMarketIpoItem,
  IpoCategoryTab,
} from '@/types/liveMarket';
import {
  getCanonicalSymbol,
  IpoDedupeIndex,
  isFalseOrDemoSymbol,
} from '@/lib/utils/ipoDeduplication';
import { predictGmpForIpo } from '@/services/mlListingGainModel';
import { IpoLogo } from '@/components/ui/IpoLogo';
import { DrhpRatingBadge } from './DrhpRatingBadge';
import { prefetchForCard } from '@/lib/client/marketPrefetch';
import {
  Search,
  Filter,
  Star,
  Flame,
  Calendar,
  Clock,
  TrendingUp,
  BarChart2,
  ExternalLink,
  Layers,
  LayoutGrid,
  List,
  Sparkles,
  ArrowUpRight,
  ArrowDownRight,
  Eye,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';


const istTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });

function isQuoteFresh(ipo: LiveMarketIpoItem): boolean {
  return Boolean(ipo.quoteUpdatedAt && Date.now() - new Date(ipo.quoteUpdatedAt).getTime() < 30 * 60_000);
}

/** Card footer: where the numbers come from and how fresh they are. */
function freshnessFor(ipo: LiveMarketIpoItem): { label: string; title: string; live: boolean } {
  const listed = getEffectiveIpoStatus(ipo) === 'listed';
  if (listed) {
    if (ipo.quoteUpdatedAt) {
      return {
        label: `NSE/BSE price · ${istTime(ipo.quoteUpdatedAt)}`,
        title: 'Exchange price via Yahoo Finance, delayed up to 15 minutes',
        live: isQuoteFresh(ipo),
      };
    }
    return { label: 'Awaiting exchange price', title: 'No exchange quote received yet', live: false };
  }
  const stamps = [ipo.subscriptionUpdatedAt, ipo.gmpUpdatedAt, ipo.lastUpdated].filter((t): t is string => Boolean(t));
  const latest = stamps.sort().pop();
  const recentCheck = ipo.liveCheckedAt ? Date.now() - new Date(ipo.liveCheckedAt).getTime() < 6 * 60_000 : false;
  if (!latest) return { label: ipo.dataSource || 'Source pending', title: 'No update time recorded', live: false };
  return {
    label: `${ipo.gmpSource || ipo.dataSource || 'InvestorGain'} · ${istTime(latest)}`,
    title: `Subscription ${ipo.subscriptionUpdatedAt ? istTime(ipo.subscriptionUpdatedAt) : '—'}, GMP ${ipo.gmpUpdatedAt ? istTime(ipo.gmpUpdatedAt) : '—'} (IST)`,
    live: recentCheck,
  };
}

interface IpoCategoriesTabsProps {
  ipos: LiveMarketIpoItem[];
  watchlist: string[];
  onToggleWatchlist: (symbol: string) => void;
  onOpenDetails: (ipo: LiveMarketIpoItem) => void;
  onOpenGmpTrend: (ipo: LiveMarketIpoItem) => void;
  onOpenStockChart: (ipo: LiveMarketIpoItem) => void;
  /** Which chart the page opens, so hovering a button prefetches the right data. */
  prefetchSurface?: 'radar' | 'live-market';
  onAnalyzeAi?: (symbol: string, companyName: string) => void;
}

export function isListingDatePastClient(dateStr?: string | null): boolean {
  if (!dateStr || dateStr === 'TBD' || dateStr === '—' || dateStr === '-' || dateStr.toLowerCase().includes('t+3')) {
    return false;
  }
  const lower = dateStr.toLowerCase();
  if (lower.includes('listed') || lower.includes('past')) {
    return true;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
    const isoParsed = Date.parse(dateStr);
    if (!isNaN(isoParsed)) {
      return Date.now() >= isoParsed;
    }
  }
  const match = dateStr.match(/(\d{1,2})[-/ ]([a-zA-Z]{3,9})(?:[-/ ](\d{2,4}))?/);
  if (match) {
    const day = parseInt(match[1], 10);
    const mStr = match[2].toLowerCase().slice(0, 3);
    let year = match[3] ? parseInt(match[3], 10) : 2026;
    if (year < 100) year += 2000;
    const months: Record<string, number> = {
      jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
      jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
    };
    const m = months[mStr];
    if (m !== undefined) {
      const listingMs = Date.UTC(year, m, day, 4, 30, 0);
      return Date.now() >= listingMs;
    }
  }
  const parsed = Date.parse(dateStr);
  if (!isNaN(parsed)) return Date.now() >= parsed;
  return false;
}

export function isBiddingStartedClient(dateStr?: string | null): boolean {
  if (!dateStr || dateStr === 'TBD' || dateStr === '—' || dateStr === '-') return false;
  const lower = dateStr.toLowerCase();
  if (lower.includes('past') || lower.includes('closed') || lower.includes('allotted') || lower.includes('listed')) {
    return true;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
    const isoParsed = Date.parse(dateStr);
    if (!isNaN(isoParsed)) {
      return Date.now() >= isoParsed;
    }
  }
  const regex = /(\d{1,2})[-/ ]([a-zA-Z]{3,9})(?:[-/ ](\d{2,4}))?/g;
  let match: RegExpExecArray | null;
  const matches: { day: number; month: number; year: number }[] = [];
  const months: Record<string, number> = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  };
  while ((match = regex.exec(dateStr)) !== null) {
    const day = parseInt(match[1], 10);
    const mStr = match[2].toLowerCase().slice(0, 3);
    let year = match[3] ? parseInt(match[3], 10) : 2026;
    if (year < 100) year += 2000;
    const m = months[mStr];
    if (m !== undefined && day >= 1 && day <= 31) {
      matches.push({ day, month: m, year });
    }
  }
  if (matches.length > 0) {
    const target = matches[0];
    const openMs = Date.UTC(target.year, target.month, target.day, 4, 30, 0); // 10:00 AM IST
    return Date.now() >= openMs;
  }
  const parsed = Date.parse(dateStr);
  if (!isNaN(parsed)) return Date.now() >= parsed;
  return false;
}

export function getEffectiveIpoStatus(ipo: LiveMarketIpoItem): 'open' | 'upcoming' | 'closed' | 'listed' {
  const sym = (ipo.symbol || '').toUpperCase().trim();
  const isJioFin = sym === 'JIOFIN';

  // An explicitly upcoming or TBD issue (such as JIOPLAT mega IPO) is never listed
  if (sym === 'JIOPLAT' && (ipo.status === 'Upcoming' || ipo.openDate === 'TBD')) {
    return 'upcoming';
  }

  const isListed =
    ipo.status === 'Listed' ||
    ipo.isListed === true ||
    isJioFin ||
    (ipo.remainingTime || '').toLowerCase().includes('listed') ||
    (typeof ipo.currentPrice === 'number' && ipo.currentPrice > 0 && ipo.dayChange !== undefined && ipo.status !== 'Upcoming') ||
    isListingDatePastClient(ipo.listingDate) ||
    isListingDatePastClient(ipo.expectedListingDate);

  if (isListed) {
    return 'listed';
  }
  const rem = (ipo.remainingTime || '').toLowerCase();
  const isClosed =
    rem.includes('bidding closed') ||
    rem.includes('closed') ||
    ipo.status === 'Closed' ||
    (ipo.closeDate && isListingDatePastClient(ipo.closeDate));

  if (isClosed) {
    return 'closed';
  }

  // If bidding start date is in the future, it is strictly UPCOMING!
  if (ipo.openDate && ipo.openDate !== 'TBD' && !isBiddingStartedClient(ipo.openDate)) {
    return 'upcoming';
  }

  if (ipo.status === 'Upcoming') {
    return 'upcoming';
  }

  if (ipo.status === 'Open' || (ipo.openDate && isBiddingStartedClient(ipo.openDate))) {
    return 'open';
  }

  return 'upcoming';
}

export function deduplicateAndEnrichIpos(ipos: LiveMarketIpoItem[]): LiveMarketIpoItem[] {
  const result: LiveMarketIpoItem[] = [];
  const index = new IpoDedupeIndex();
  for (const rawIpo of ipos) {
    if (isFalseOrDemoSymbol(rawIpo.symbol)) continue;
    const canonical = getCanonicalSymbol(rawIpo.symbol);
    const isDupIdx = index.findMatch(canonical, rawIpo.companyName);

    const rawPrices = String(rawIpo.priceBand || '').replace(/,/g, '').match(/\d+(?:\.\d+)?/g);
    const parsedMax = rawPrices && rawPrices.length > 0 ? parseFloat(rawPrices[rawPrices.length - 1]) : 100;
    const parsedMin = rawPrices && rawPrices.length > 0 ? parseFloat(rawPrices[0]) : parsedMax;
    const pHigh = rawIpo.priceHigh || rawIpo.issuePrice || rawIpo.priceLow || (rawPrices ? parsedMax : 0);
    const pLow = rawIpo.priceLow || parsedMin || pHigh;

    const series: 'EQ' | 'SME' | 'DEBT' = rawIpo.series === 'DEBT' ? 'DEBT' : (rawIpo.series === 'SME' ? 'SME' : 'EQ');
    const lot = series === 'DEBT' ? 1 : (rawIpo.lotSize && rawIpo.lotSize > 0 ? rawIpo.lotSize : 0); // 0 = unknown, shown as —
    const minInv = rawIpo.minInvestment || (lot && pHigh ? pHigh * lot : 0);

    const sanitized: LiveMarketIpoItem = {
      ...rawIpo,
      symbol: canonical || rawIpo.symbol,
      id: (canonical || rawIpo.symbol).toLowerCase(),
      priceHigh: pHigh,
      priceLow: pLow,
      series,
      lotSize: lot,
      minInvestment: minInv,
    };

    if (isDupIdx === -1) {
      const idx = result.length;
      result.push(sanitized);
      index.add(idx, sanitized.symbol, sanitized.companyName);
    } else {
      const existing = result[isDupIdx];
      const isMergedListed = getEffectiveIpoStatus(existing) === 'listed' || getEffectiveIpoStatus(sanitized) === 'listed';
      const chosenSeries: 'EQ' | 'SME' | 'DEBT' = (existing.series === 'SME' || sanitized.series === 'SME') ? 'SME' : (existing.series === 'DEBT' || sanitized.series === 'DEBT' ? 'DEBT' : 'EQ');
      const chosenLot = chosenSeries === 'DEBT' ? 1 : (existing.lotSize > 0 ? existing.lotSize : sanitized.lotSize);
      const chosenMinInv = existing.minInvestment || sanitized.minInvestment || existing.priceHigh * chosenLot;

      result[isDupIdx] = {
        ...existing,
        ...sanitized,
        symbol: canonical || existing.symbol,
        id: (canonical || existing.symbol).toLowerCase(),
        series: chosenSeries,
        lotSize: chosenLot,
        minInvestment: chosenMinInv,
        status: isMergedListed ? 'Listed' : (existing.status === 'Open' || sanitized.status === 'Open' ? 'Open' : (sanitized.status || existing.status)),
        isListed: isMergedListed,
        gmp: (sanitized.gmp && sanitized.gmp > 0) ? sanitized.gmp : existing.gmp,
        gmpPercent: (sanitized.gmpPercent && sanitized.gmpPercent > 0) ? sanitized.gmpPercent : existing.gmpPercent,
        isAiPredictedGmp: sanitized.isAiPredictedGmp ?? existing.isAiPredictedGmp,
      };
      index.add(isDupIdx, result[isDupIdx].symbol, result[isDupIdx].companyName);
    }
  }

  // Pass 2: Predict GMP for any Open or Upcoming IPO with flat 0 or missing GMP!
  return result.map((item) => {
    const eff = getEffectiveIpoStatus(item);
    if (eff !== 'listed' && item.series !== 'DEBT' && !item.hasGmpData && !item.isAiPredictedGmp && (!item.gmp || item.gmp <= 0) && item.priceHigh > 0) {
      const pHigh = item.priceHigh || item.priceLow || item.issuePrice || 0;
      const ml = predictGmpForIpo({
        symbol: item.symbol,
        companyName: item.companyName,
        price: pHigh,
        series: item.series,
        currentSubscription: item.currentSubscription || 0,
        qibSubscription: item.qibSubscription || 0,
        retailSubscription: item.retailSubscription || 0,
        niiSubscription: item.niiSubscription || 0,
        status: eff === 'open' ? 'Open' : 'Upcoming',
      });
      if (ml.predictedGmp > 0) {
        return {
          ...item,
          gmp: ml.predictedGmp,
          gmpPercent: ml.predictedGainPct,
          isAiPredictedGmp: true,
          predictedListingPrice: ml.predictedListingPrice,
        };
      }
    }
    return item;
  });
}

export function computeLiveMarketOverview(ipos: LiveMarketIpoItem[]) {
  const deduped = deduplicateAndEnrichIpos(ipos);
  let upcomingCount = 0;
  let openCount = 0;
  let closedCount = 0;
  let recentlyListedCount = 0;
  let closingSoonCount = 0;

  for (const item of deduped) {
    const eff = getEffectiveIpoStatus(item);
    if (eff === 'open') {
      openCount++;
      if (item.isClosingSoon || (item.remainingTime && (item.remainingTime.includes('Hours Left') || item.remainingTime === 'Closes today'))) {
        closingSoonCount++;
      }
    } else if (eff === 'upcoming') {
      upcomingCount++;
    } else if (eff === 'closed') {
      closedCount++;
    } else if (eff === 'listed') {
      recentlyListedCount++;
    }
  }

  const listed = deduped.filter((i) => getEffectiveIpoStatus(i) === 'listed');
  const primary = deduped.filter((i) => getEffectiveIpoStatus(i) !== 'listed');

  const validGainers = listed.filter((i) => i.currentPrice && i.dayChangePercent !== undefined);
  const topGainer = validGainers.length > 0
    ? [...validGainers].sort((a, b) => (b.dayChangePercent || 0) - (a.dayChangePercent || 0))[0]
    : listed[0];

  const validSubscribed = primary.filter((i) => (i.currentSubscription || 0) > 0);
  const topSubscribed = validSubscribed.length > 0
    ? [...validSubscribed].sort((a, b) => (b.currentSubscription || 0) - (a.currentSubscription || 0))[0]
    : primary[0];

  const validGmp = primary.filter((i) => (i.gmp || 0) > 0);
  const topGmp = validGmp.length > 0
    ? [...validGmp].sort((a, b) => (b.gmpPercent || 0) - (a.gmpPercent || 0))[0]
    : primary[0];

  return {
    upcomingCount,
    openCount,
    closedCount,
    closingSoonCount,
    recentlyListedCount,
    totalTrackedCount: deduped.length,
    topGainer,
    topSubscribed,
    topGmp,
  };
}

const IpoCategoriesTabsView: React.FC<IpoCategoriesTabsProps> = ({
  ipos,
  watchlist,
  onToggleWatchlist,
  onOpenDetails,
  onOpenGmpTrend,
  onOpenStockChart,
  prefetchSurface = 'radar',
  onAnalyzeAi,
}) => {
  const [activeTab, setActiveTab] = useState<IpoCategoryTab>('open');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [seriesFilter, setSeriesFilter] = useState<'all' | 'EQ' | 'SME' | 'DEBT'>('all');
  const [watchlistOnly, setWatchlistOnly] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<'gmp' | 'subscription' | 'issuesize' | 'listingdate' | 'price' | 'change' | 'drhp'>('gmp');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  // Render cards in pages: drawing all ~360 listed IPOs at once froze the page on every update.
  const PAGE_SIZE = 24;
  const filterKey = [activeTab, searchQuery, seriesFilter, watchlistOnly, sortBy, viewMode].join('|');
  const [shown, setShown] = useState<{ key: string; count: number }>({ key: filterKey, count: PAGE_SIZE });
  const visibleCount = shown.key === filterKey ? shown.count : PAGE_SIZE;

  // Deduplicate ipos by canonical symbol and company name so NO tab or grid ever renders duplicate cards!
  const deduplicatedIpos = useMemo(() => deduplicateAndEnrichIpos(ipos), [ipos]);

  // Counts by category (strictly categorized by effective bidding lifecycle)
  const counts = useMemo(() => {
    let upcoming = 0;
    let open = 0;
    let closed = 0;
    let listed = 0;
    for (const ipo of deduplicatedIpos) {
      const eff = getEffectiveIpoStatus(ipo);
      if (eff === 'open') open++;
      else if (eff === 'upcoming') upcoming++;
      else if (eff === 'closed') closed++;
      else if (eff === 'listed') listed++;
    }
    return { upcoming, open, closed, listed };
  }, [deduplicatedIpos]);

  // Filter & Sort
  const filteredIpos = useMemo(() => {
    return deduplicatedIpos
      .filter((ipo) => {
        const eff = getEffectiveIpoStatus(ipo);
        // Tab matching
        if (activeTab === 'upcoming' && eff !== 'upcoming') return false;
        if (activeTab === 'open' && eff !== 'open') return false;
        if (activeTab === 'closed' && eff !== 'closed') return false;
        if (activeTab === 'listed' && eff !== 'listed') return false;

        // Series matching
        if (seriesFilter !== 'all' && ipo.series !== seriesFilter) return false;

        // Watchlist filter
        if (watchlistOnly && !watchlist.includes(ipo.symbol.toUpperCase())) return false;

        // Search query
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase().trim();
          const matchSym = ipo.symbol.toLowerCase().includes(q);
          const matchName = ipo.companyName.toLowerCase().includes(q);
          if (!matchSym && !matchName) return false;
        }

        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'gmp') return b.gmpPercent - a.gmpPercent;
        if (sortBy === 'drhp') return (b.drhpRating?.score ?? -1) - (a.drhpRating?.score ?? -1);
        if (sortBy === 'subscription') return b.currentSubscription - a.currentSubscription;
        if (sortBy === 'price') return (b.currentPrice || b.priceHigh) - (a.currentPrice || a.priceHigh);
        if (sortBy === 'change') return (b.dayChangePercent || 0) - (a.dayChangePercent || 0);
        if (sortBy === 'issuesize') return b.priceHigh * b.lotSize - a.priceHigh * a.lotSize;
        return 0;
      });
  }, [deduplicatedIpos, activeTab, seriesFilter, watchlistOnly, searchQuery, sortBy, watchlist]);
  const visibleIpos = useMemo(() => filteredIpos.slice(0, visibleCount), [filteredIpos, visibleCount]);

  return (
    <div className="space-y-5">
      {/* Category Tabs & Controls Bar */}
      <div className="glass-panel p-4 rounded-2xl border border-white/10 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          {/* Main 4 Category Tabs */}
          <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-slate-900/90 border border-white/5">
            {[
              { id: 'open', label: 'Open for Bidding', count: counts.open, live: true },
              { id: 'upcoming', label: 'Upcoming', count: counts.upcoming },
              { id: 'closed', label: 'Closed / Past', count: counts.closed },
              { id: 'listed', label: 'Listed Market', count: counts.listed },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as any)}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition cursor-pointer flex items-center gap-2 ${
                  activeTab === tab.id
                    ? 'bg-cyan-500 text-slate-950 font-extrabold'
                    : 'text-slate-400 hover:text-white hover:bg-white/5'
                }`}
              >
                {tab.live && activeTab === tab.id ? (
                  <span className="w-2 h-2 rounded-full bg-slate-950 animate-ping" />
                ) : tab.live ? (
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                ) : null}
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.2 rounded text-[10px] font-mono ${
                    activeTab === tab.id ? 'bg-slate-950/20 text-slate-950' : 'bg-white/5 text-slate-400'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            ))}
          </div>

          {/* Quick Filter Controls: Series, Watchlist, View Mode */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Watchlist Toggle */}
            <button
              onClick={() => setWatchlistOnly(!watchlistOnly)}
              className={`px-3 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer flex items-center gap-1.5 ${
                watchlistOnly
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                  : 'bg-slate-900 border-white/10 text-slate-400 hover:text-white'
              }`}
            >
              <Star className={`w-3.5 h-3.5 ${watchlistOnly ? 'fill-amber-400 text-amber-400' : ''}`} />
              <span>Watchlist</span>
              {watchlist.length > 0 && (
                <span className="px-1 py-0.2 rounded text-[10px] font-mono bg-white/10 text-slate-300">
                  {watchlist.length}
                </span>
              )}
            </button>

            {/* Segment Selector (Mainboard vs SME vs Debt) */}
            <div className="flex items-center p-1 rounded-xl bg-slate-900 border border-white/10 text-xs">
              <button
                onClick={() => setSeriesFilter('all')}
                className={`px-2.5 py-1 rounded-md transition cursor-pointer ${
                  seriesFilter === 'all' ? 'bg-white/15 text-white font-semibold' : 'text-slate-400 hover:text-white'
                }`}
              >
                All
              </button>
              <button
                onClick={() => setSeriesFilter('EQ')}
                className={`px-2.5 py-1 rounded-md transition cursor-pointer ${
                  seriesFilter === 'EQ' ? 'bg-blue-500/20 text-blue-300 font-semibold' : 'text-slate-400 hover:text-white'
                }`}
              >
                Mainboard
              </button>
              <button
                onClick={() => setSeriesFilter('SME')}
                className={`px-2.5 py-1 rounded-md transition cursor-pointer ${
                  seriesFilter === 'SME' ? 'bg-purple-500/20 text-purple-300 font-semibold' : 'text-slate-400 hover:text-white'
                }`}
              >
                SME
              </button>
              <button
                onClick={() => setSeriesFilter('DEBT')}
                className={`px-2.5 py-1 rounded-md transition cursor-pointer ${
                  seriesFilter === 'DEBT' ? 'bg-amber-500/20 text-amber-300 font-semibold' : 'text-slate-400 hover:text-white'
                }`}
              >
                Debt
              </button>
            </div>

            {/* View Mode Toggle */}
            <div className="flex items-center p-1 rounded-xl bg-slate-900 border border-white/10">
              <button
                onClick={() => setViewMode('grid')}
                title="Grid View"
                className={`p-1.5 rounded-lg transition cursor-pointer ${
                  viewMode === 'grid' ? 'bg-white/15 text-white' : 'text-slate-500 hover:text-white'
                }`}
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                onClick={() => setViewMode('table')}
                title="Table View"
                className={`p-1.5 rounded-lg transition cursor-pointer ${
                  viewMode === 'table' ? 'bg-white/15 text-white' : 'text-slate-500 hover:text-white'
                }`}
              >
                <List className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Search & Sort Controls Row */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-white/5">
          {/* Search Box */}
          <div className="relative w-full sm:w-96">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search IPO or company (e.g. Tata, Swiggy, Premier)..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950/80 border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500/50"
            />
          </div>

          {/* Sort Dropdown */}
          <div className="flex items-center gap-2 w-full sm:w-auto justify-end text-xs text-slate-400">
            <span className="shrink-0 flex items-center gap-1 font-medium">
              <Filter className="w-3.5 h-3.5" />
              Sort By:
            </span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="bg-slate-950/90 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-500/50 cursor-pointer"
            >
              <option value="gmp">Highest GMP (%)</option>
              <option value="subscription">Highest Subscription (x)</option>
              <option value="drhp">Highest DRHP Rating</option>
              <option value="price">Issue / Current Price</option>
              <option value="change">Day % Change</option>
              <option value="issuesize">Issue Size</option>
            </select>
          </div>
        </div>
      </div>

      {/* Grid or Table Listing */}
      {filteredIpos.length === 0 ? (
        <div className="glass-card p-12 rounded-2xl border border-white/10 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-cyan-500/10 text-cyan-400 flex items-center justify-center mx-auto">
            <Search className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-white">No IPOs match your criteria</h3>
          <p className="text-xs text-slate-400 max-w-sm mx-auto">
            Try adjusting your search query, selecting &quot;All Series&quot;, or clearing the watchlist filter.
          </p>
        </div>
      ) : viewMode === 'grid' ? (
        /* Card Grid View */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {visibleIpos.map((ipo) => {
            const isWatchlisted = watchlist.includes(ipo.symbol.toUpperCase());
            const effStatus = getEffectiveIpoStatus(ipo);
            const isOpen = effStatus === 'open';
            const isUpcoming = effStatus === 'upcoming';
            const isListed = effStatus === 'listed';
            const isClosed = effStatus === 'closed';

            return (
              <div
                key={ipo.symbol}
                className="glass-card rounded-2xl p-5 border border-white/10 flex flex-col justify-between hover:border-cyan-500/40 transition group relative"
              >
                <div>
                  {/* Card Top: Badges & Watchlist */}
                  <div className="flex items-start justify-between gap-3 mb-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <IpoLogo symbol={ipo.symbol} companyName={ipo.companyName} size="md" />
                      <div className="space-y-1 min-w-0">
                        <h4 className="text-sm font-bold text-white leading-snug line-clamp-2 group-hover:text-cyan-300 transition">
                          {ipo.companyName || ipo.symbol}
                        </h4>
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[10px] font-semibold ${
                            ipo.series === 'DEBT'
                              ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                              : ipo.series === 'SME'
                              ? 'bg-purple-500/15 text-purple-300 border border-purple-500/30'
                              : 'bg-blue-500/15 text-blue-300 border border-blue-500/30'
                          }`}
                        >
                          {ipo.series}
                        </span>
                        <DrhpRatingBadge rating={ipo.drhpRating} />
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {isOpen ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                          Open
                        </span>
                      ) : isUpcoming ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500/15 text-blue-300 border border-blue-500/30">
                          Upcoming
                        </span>
                      ) : isListed ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                          Listed
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-800 text-slate-300 border border-slate-700/50 flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                          Closed
                        </span>
                      )}

                      {/* Watchlist Star Button */}
                      <button
                        onClick={() => onToggleWatchlist(ipo.symbol)}
                        title={isWatchlisted ? 'Remove from Watchlist' : 'Add to Watchlist'}
                        className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-400 hover:text-amber-400 transition cursor-pointer"
                      >
                        <Star className={`w-3.5 h-3.5 ${isWatchlisted ? 'fill-amber-400 text-amber-400' : ''}`} />
                      </button>
                    </div>
                  </div>

                  {/* Dates / Remaining Time */}
                  <div className="flex items-center justify-between text-[11px] font-mono py-1.5 px-2.5 rounded-lg bg-slate-950/50 border border-white/5 mb-3 text-slate-400">
                    <span className="flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5 text-cyan-400" />
                      {isUpcoming
                        ? `Opens: ${ipo.openDate || 'TBD'}`
                        : isOpen
                        ? `Closes: ${ipo.closeDate || 'TBD'}`
                        : isListed
                        ? `Listed: ${ipo.listingDate && ipo.listingDate !== 'TBD' ? ipo.listingDate : (ipo.closeDate ? `Listed (${ipo.closeDate})` : 'Listed on Exchange')}`
                        : `Closed: ${ipo.closeDate || 'Recent Offering'}`}
                    </span>
                    {isOpen && ipo.remainingTime && (
                      <span className="text-amber-300 font-bold flex items-center gap-1">
                        <Clock className="w-3 h-3 text-amber-400 animate-spin" />
                        {ipo.remainingTime}
                      </span>
                    )}
                  </div>

                  {/* Pricing Grid */}
                  <div className="grid grid-cols-2 gap-2 mb-3">
                    <div className="p-2.5 rounded-xl bg-slate-950/50 border border-white/5">
                      <span className="text-[10px] text-slate-400 font-medium flex items-center justify-between">
                        <span>{isListed ? 'Current Price (LTP)' : 'Price Band'}</span>
                        {isListed && typeof ipo.currentPrice === 'number' && isQuoteFresh(ipo) && (
                          <span
                            className="flex items-center gap-1 text-[9px] text-emerald-400 font-mono font-bold"
                            title={ipo.quoteUpdatedAt ? `Exchange price as of ${new Date(ipo.quoteUpdatedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })} IST (delayed up to 15 min)` : 'Delayed up to 15 min'}
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                            LIVE
                          </span>
                        )}
                      </span>
                      <span className={`font-mono text-sm font-extrabold mt-0.5 block truncate ${isListed ? 'text-emerald-400' : 'text-white'}`}>
                        {isListed ? (
                          ipo.currentPrice !== undefined && ipo.currentPrice !== null ? (
                            `₹${ipo.currentPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                          ) : ipo.listingPrice ? (
                            `Listed ₹${ipo.listingPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                          ) : (
                            '—'
                          )
                        ) : (
                          ipo.priceBand || '—'
                        )}
                      </span>
                    </div>

                    {(() => {
                      const rawPrices = String(ipo.priceBand || '').replace(/,/g, '').match(/\d+(?:\.\d+)?/g);
                      const parsedMax = rawPrices && rawPrices.length > 0 ? parseFloat(rawPrices[rawPrices.length - 1]) : 0;
                      const effectivePrice = ipo.priceHigh || ipo.issuePrice || ipo.priceLow || parsedMax || 0;

                      const displayLot = ipo.series === 'DEBT' ? 1 : (ipo.lotSize && ipo.lotSize > 0 ? ipo.lotSize : 0); // 0 = unknown, shown as —

                      const displayMinInv = ipo.minInvestment || (displayLot > 0 && effectivePrice > 0 ? effectivePrice * displayLot : 0);

                      return (
                        <div className="p-2.5 rounded-xl bg-slate-950/50 border border-white/5">
                          <span className="text-[10px] text-slate-400 font-medium block">
                            {isListed
                              ? "Today's Change (vs Last Close)"
                              : ipo.series === 'DEBT'
                              ? `Min Lot (${displayLot || '—'} ${displayLot === 1 ? 'unit' : 'units'})`
                              : `Lot Size (${displayLot ? `${displayLot} shares` : '—'})`}
                          </span>
                          {isListed ? (
                            (() => {
                              if (typeof ipo.currentPrice !== 'number' || typeof ipo.previousClose !== 'number') {
                                return <span className="font-mono text-xs text-slate-500 mt-0.5 block">— (no quote yet)</span>;
                              }
                              const prev = ipo.previousClose;
                              const diff = typeof ipo.dayChange === 'number' ? ipo.dayChange : Number((ipo.currentPrice - prev).toFixed(2));
                              const pct = typeof ipo.dayChangePercent === 'number'
                                ? ipo.dayChangePercent
                                : (prev > 0 ? Number(((diff / prev) * 100).toFixed(2)) : 0);

                              return (
                                <div>
                                  <span
                                    className={`font-mono text-sm font-bold mt-0.5 block ${
                                      diff > 0
                                        ? 'text-emerald-400'
                                        : diff < 0
                                        ? 'text-rose-400'
                                        : 'text-slate-400'
                                    }`}
                                  >
                                    {diff >= 0 ? '+' : ''}₹{diff.toFixed(2)}{' '}
                                    <span className="text-xs font-normal">
                                      ({pct >= 0 ? '+' : ''}{pct}%)
                                    </span>
                                  </span>
                                  <span className="text-[10px] text-slate-400 block font-mono mt-0.5 truncate">
                                    vs Close: ₹{prev.toFixed(2)}
                                  </span>
                                </div>
                              );
                            })()
                          ) : (
                            <span className="font-mono text-sm font-bold text-cyan-300 mt-0.5 block">
                              {displayMinInv ? `₹${displayMinInv.toLocaleString('en-IN')}` : '—'}
                            </span>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  {/* Tailored Category Metrics Banner */}
                  {isListed ? (
                    /* LISTED MARKET TELEMETRY BANNER */
                    <div className="space-y-2 p-3 rounded-xl bg-slate-900/60 border border-white/5 mb-4">
                      <div className="grid grid-cols-3 gap-2 text-xs">
                        <div>
                          <span className="text-slate-400 block text-[10px]">Prev Close</span>
                          <span className="font-mono font-bold text-slate-200">
                            ₹{(ipo.previousClose || ipo.issuePrice || ipo.listingPrice || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px]">Issue Price</span>
                          <span className="font-mono font-bold text-slate-200">
                            {ipo.issuePrice
                              ? `₹${ipo.issuePrice.toLocaleString('en-IN')}`
                              : ipo.priceHigh
                              ? `₹${ipo.priceHigh.toLocaleString('en-IN')}`
                              : ipo.priceBand || '—'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px]">Listing Price</span>
                          <span className="font-mono font-bold text-slate-200">
                            {ipo.listingPrice ? `₹${ipo.listingPrice.toLocaleString('en-IN')}` : '—'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between pt-1.5 border-t border-white/5 text-xs">
                        <span className="text-slate-400 flex items-center gap-1">
                          <BarChart2 className="w-3.5 h-3.5 text-cyan-400" />
                          Traded Volume
                        </span>
                        <span className="font-mono font-semibold text-slate-300">
                          {ipo.volume !== undefined && ipo.volume !== null && ipo.volume > 0
                            ? `${ipo.volume.toLocaleString('en-IN')} shares`
                            : ipo.issueSize && ipo.issueSize !== '—'
                            ? `Issue: ${ipo.issueSize}`
                            : 'Exchange Traded'}
                        </span>
                      </div>
                    </div>
                  ) : (
                    /* PRIMARY IPO SUBSCRIPTION & GMP BANNER (Upcoming, Open, Closed) */
                    <div className="space-y-2 p-3 rounded-xl bg-slate-900/60 border border-white/5 mb-4">
                      {/* Subscription multiple */}
                      <div>
                        <div className="flex items-center justify-between text-xs mb-1">
                          <span className="text-slate-400 flex items-center gap-1">
                            <BarChart2 className="w-3.5 h-3.5 text-cyan-400" />
                            {activeTab === 'closed' ? 'Final Subscription' : 'Subscription'}
                          </span>
                          <span className="font-mono font-bold text-cyan-300">
                            {ipo.currentSubscription > 0 ? `${ipo.currentSubscription}x` : isUpcoming ? 'Awaiting Open' : '—'}
                          </span>
                        </div>
                        {/* Sub-category pills */}
                        {ipo.series === 'DEBT' ? (
                          <div className="p-1 rounded bg-white/5 text-[10px] font-mono text-center text-slate-400">
                            Exchange Public Tranche (Overall: {ipo.currentSubscription > 0 ? `${ipo.currentSubscription}x` : 'Open'})
                          </div>
                        ) : (ipo.retailSubscription > 0 || ipo.niiSubscription > 0 || ipo.qibSubscription > 0) ? (
                          <div className="grid grid-cols-3 gap-1 pt-1 text-[10px] font-mono text-center">
                            <div className="p-1 rounded bg-white/5">
                              <span className="text-slate-400 block text-[9px]">Retail</span>
                              <span className="text-slate-200 font-semibold">{ipo.retailSubscription}x</span>
                            </div>
                            <div className="p-1 rounded bg-white/5">
                              <span className="text-slate-400 block text-[9px]">NII</span>
                              <span className="text-slate-200 font-semibold">{ipo.niiSubscription}x</span>
                            </div>
                            <div className="p-1 rounded bg-white/5">
                              <span className="text-slate-400 block text-[9px]">QIB</span>
                              <span className="text-slate-200 font-semibold">{ipo.qibSubscription}x</span>
                            </div>
                          </div>
                        ) : null}
                      </div>

                      {/* GMP Metric */}
                      <div className="flex items-center justify-between pt-1.5 border-t border-white/5 text-xs">
                        <span className="text-slate-400 flex items-center gap-1">
                          <Flame className={`w-3.5 h-3.5 ${ipo.isAiPredictedGmp ? 'text-cyan-400' : 'text-purple-400'}`} />
                          <span>{ipo.isAiPredictedGmp ? 'AI Predicted GMP' : 'Estimated GMP'}</span>
                          {ipo.isAiPredictedGmp && (
                            <span className="px-1 py-0.2 rounded text-[8px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 flex items-center gap-0.5 ml-0.5">
                              <Sparkles className="w-2.5 h-2.5" />
                              ML Model
                            </span>
                          )}
                        </span>
                        {ipo.series === 'DEBT' ? (
                          <span className="font-mono text-xs text-slate-400">
                            N/A (Debt Instrument)
                          </span>
                        ) : ipo.gmp > 0 || (ipo.hasGmpData && ipo.gmp < 0) ? (
                          <div className={`flex items-center gap-1 font-mono font-bold ${ipo.isAiPredictedGmp ? 'text-cyan-300' : 'text-purple-300'}`}>
                            <span>{ipo.gmp < 0 ? '-' : '+'}₹{Math.abs(ipo.gmp)}</span>
                            <span className={`text-[10px] px-1.5 py-0.2 rounded ${ipo.isAiPredictedGmp ? 'bg-cyan-500/15 border border-cyan-500/25 text-cyan-300' : 'bg-purple-500/15 border border-purple-500/25'}`}>
                              {ipo.gmpPercent < 0 ? '' : '+'}{ipo.gmpPercent}%
                            </span>
                          </div>
                        ) : (
                          <span className="font-mono text-xs text-slate-400">
                            {ipo.hasGmpData === false ? '—' : '₹0 (Flat)'}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Data Source & Freshness Reconciliation Tag */}
                <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono mb-2 pt-2 border-t border-white/5">
                  {(() => {
                    const fresh = freshnessFor(ipo);
                    return (
                      <span className="flex items-center gap-1.5 text-slate-400 min-w-0" title={fresh.title}>
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${fresh.live ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
                        <span className="truncate">{fresh.label}</span>
                      </span>
                    );
                  })()}
                  <span className="text-slate-400">
                    {ipo.remainingTime || 'Live Feed'}
                  </span>
                </div>

                {/* Quick Action Buttons */}
                <div className="grid grid-cols-4 gap-1.5 pt-1 border-t border-white/10">
                  <button
                    onClick={() => onOpenDetails(ipo)}
                      onMouseEnter={() => prefetchForCard(ipo, 'details', prefetchSurface)}
                      onFocus={() => prefetchForCard(ipo, 'details', prefetchSurface)}
                    className="py-1.5 px-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 hover:text-white text-[11px] font-semibold transition cursor-pointer flex items-center justify-center gap-1 shadow-sm"
                  >
                    <Eye className="w-3 h-3 text-cyan-400" />
                    <span>Details</span>
                  </button>

                  {isListed ? (
                    <button
                      onClick={() => onOpenStockChart(ipo)}
                      onMouseEnter={() => prefetchForCard(ipo, 'chart', prefetchSurface)}
                      onFocus={() => prefetchForCard(ipo, 'chart', prefetchSurface)}
                      className="col-span-2 py-1.5 px-2 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-300 hover:text-cyan-100 text-[11px] font-bold transition cursor-pointer flex items-center justify-center gap-1"
                    >
                      <TrendingUp className="w-3 h-3 text-cyan-400 animate-pulse" />
                      <span>Live Chart</span>
                    </button>
                  ) : (
                    <>
                      <button
                        onClick={() => onOpenGmpTrend(ipo)}
                      onMouseEnter={() => prefetchForCard(ipo, 'gmp', prefetchSurface)}
                      onFocus={() => prefetchForCard(ipo, 'gmp', prefetchSurface)}
                        className="py-1.5 px-1.5 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 border border-purple-500/30 text-purple-300 hover:text-purple-200 text-[11px] font-semibold transition cursor-pointer flex items-center justify-center gap-1"
                      >
                        <Flame className="w-3 h-3 text-purple-400" />
                        <span>GMP</span>
                      </button>

                      <button
                        onClick={() => onOpenStockChart(ipo)}
                      onMouseEnter={() => prefetchForCard(ipo, 'chart', prefetchSurface)}
                      onFocus={() => prefetchForCard(ipo, 'chart', prefetchSurface)}
                        className="py-1.5 px-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-300 hover:text-cyan-200 text-[11px] font-semibold transition cursor-pointer flex items-center justify-center gap-1"
                      >
                        <TrendingUp className="w-3 h-3 text-cyan-400" />
                        <span>Chart</span>
                      </button>
                    </>
                  )}

                  {onAnalyzeAi && (
                    <button
                      onClick={() => onAnalyzeAi(ipo.symbol, ipo.companyName)}
                      className="py-1.5 px-1.5 rounded-lg bg-purple-600/20 hover:bg-purple-600/35 border border-purple-500/40 text-purple-300 hover:text-purple-100 text-[11px] font-semibold transition cursor-pointer flex items-center justify-center gap-1"
                      title="Analyze with AI DRHP RAG model"
                    >
                      <Sparkles className="w-3 h-3 text-purple-400" />
                      <span>DRHP</span>
                    </button>
                  )}
                  {isInAllotmentWindow(ipo, todayInIst()) && (
                    <Link
                      href={`/allotment/${encodeURIComponent(ipo.symbol)}`}
                      className="py-1.5 px-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 hover:text-emerald-200 text-[11px] font-semibold transition flex items-center justify-center gap-1"
                      title="Check allotment for this IPO"
                    >
                      <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                      <span>Allotment</span>
                    </Link>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Detailed Table View */
        <div className="glass-card rounded-2xl border border-white/10 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-white/10 bg-slate-950/70 text-slate-400 font-semibold">
                  <th className="py-3 px-4 w-10">★</th>
                  <th className="py-3 px-4">Company & Symbol</th>
                  {activeTab === 'listed' ? (
                    <>
                      <th className="py-3 px-4">Current Price (LTP)</th>
                      <th className="py-3 px-4">Today&apos;s Change (vs Close)</th>
                      <th className="py-3 px-4">Prev Close / Issue</th>
                      <th className="py-3 px-4">Traded Volume</th>
                    </>
                  ) : activeTab === 'closed' ? (
                    <>
                      <th className="py-3 px-4">Price Band</th>
                      <th className="py-3 px-4">Final Subscription</th>
                      <th className="py-3 px-4">Estimated GMP</th>
                      <th className="py-3 px-4">Allotment / Listing</th>
                    </>
                  ) : (
                    <>
                      <th className="py-3 px-4">Price Band</th>
                      <th className="py-3 px-4">
                        {activeTab === 'open' ? 'Subscription (Total / QIB)' : 'Dates'}
                      </th>
                      <th className="py-3 px-4">Estimated GMP</th>
                      <th className="py-3 px-4">Lot Size / Issue</th>
                    </>
                  )}
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {visibleIpos.map((ipo) => {
                  const isWatchlisted = watchlist.includes(ipo.symbol.toUpperCase());
                  const effStatus = getEffectiveIpoStatus(ipo);
                  const isListed = effStatus === 'listed';

                  return (
                    <tr key={ipo.symbol} className="hover:bg-white/[0.02] transition">
                      <td className="py-3.5 px-4 text-center">
                        <button
                          onClick={() => onToggleWatchlist(ipo.symbol)}
                          title="Watchlist"
                          className="cursor-pointer text-slate-500 hover:text-amber-400"
                        >
                          <Star className={`w-3.5 h-3.5 ${isWatchlisted ? 'fill-amber-400 text-amber-400' : ''}`} />
                        </button>
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2.5">
                          <IpoLogo symbol={ipo.symbol} companyName={ipo.companyName} size="sm" />
                          <div className="min-w-0">
                            <p className="font-semibold text-white text-xs sm:text-sm line-clamp-1 max-w-[240px]">
                              {ipo.companyName || ipo.symbol}
                            </p>
                            <span
                              className={`inline-block mt-0.5 px-1.5 py-0.2 rounded text-[9px] font-semibold ${
                                ipo.series === 'DEBT'
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : ipo.series === 'SME'
                                  ? 'bg-purple-500/15 text-purple-300'
                                  : 'bg-white/5 text-slate-300'
                              }`}
                            >
                              {ipo.series}
                            </span>{' '}
                            <DrhpRatingBadge rating={ipo.drhpRating} compact />
                          </div>
                        </div>
                      </td>

                      {activeTab === 'listed' ? (
                        <>
                          <td className="py-3.5 px-4 font-mono font-extrabold text-emerald-400 text-sm">
                            <div className="flex items-center gap-1.5">
                              {typeof ipo.currentPrice === 'number' && isQuoteFresh(ipo) && (
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                              )}
                              <span>
                                {ipo.currentPrice !== undefined && ipo.currentPrice !== null
                                  ? `₹${ipo.currentPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                                  : ipo.listingPrice
                                  ? `Listed ₹${ipo.listingPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                                  : '—'}
                              </span>
                            </div>
                          </td>
                          <td className="py-3.5 px-4">
                            {(() => {
                              if (typeof ipo.currentPrice !== 'number' || typeof ipo.previousClose !== 'number') {
                                return <span className="font-mono text-xs text-slate-500 mt-0.5 block">— (no quote yet)</span>;
                              }
                              const prev = ipo.previousClose;
                              const diff = typeof ipo.dayChange === 'number' ? ipo.dayChange : Number((ipo.currentPrice - prev).toFixed(2));
                              const pct = typeof ipo.dayChangePercent === 'number'
                                ? ipo.dayChangePercent
                                : (prev > 0 ? Number(((diff / prev) * 100).toFixed(2)) : 0);

                              return (
                                <div>
                                  <span
                                    className={`font-mono font-bold block ${
                                      diff > 0
                                        ? 'text-emerald-400'
                                        : diff < 0
                                        ? 'text-rose-400'
                                        : 'text-slate-400'
                                    }`}
                                  >
                                    {diff >= 0 ? '+' : ''}₹{diff.toFixed(2)} ({pct >= 0 ? '+' : ''}{pct}%)
                                  </span>
                                  <span className="text-[10px] text-slate-400 font-mono block">
                                    vs Close: ₹{prev.toFixed(2)}
                                  </span>
                                </div>
                              );
                            })()}
                          </td>
                          <td className="py-3.5 px-4 font-mono text-slate-300 text-xs">
                            <div>
                              <span>
                                {ipo.issuePrice ? `₹${ipo.issuePrice.toLocaleString('en-IN')}` : '—'} /{' '}
                                {ipo.listingPrice ? `₹${ipo.listingPrice.toLocaleString('en-IN')}` : '—'}
                              </span>
                              <span className="block text-[10px] text-slate-400">
                                Prev Close: ₹{(ipo.previousClose || ipo.issuePrice || ipo.listingPrice || 0).toFixed(2)}
                              </span>
                            </div>
                          </td>
                          <td className="py-3.5 px-4 font-mono text-slate-300 text-xs">
                            {ipo.volume !== undefined && ipo.volume !== null && ipo.volume > 0
                              ? ipo.volume.toLocaleString('en-IN')
                              : '—'}
                          </td>
                        </>
                      ) : activeTab === 'closed' ? (
                        <>
                          <td className="py-3.5 px-4 font-mono font-semibold text-white">
                            {ipo.priceBand}
                          </td>
                          <td className="py-3.5 px-4">
                            <span className="font-mono text-cyan-300 font-bold block">{ipo.hasSubscriptionData === false ? '—' : `${ipo.currentSubscription}x`}</span>
                            {ipo.series !== 'DEBT' && ipo.qibSubscription > 0 && (
                              <span className="text-[10px] text-slate-400 block font-mono">QIB: {ipo.qibSubscription}x</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4">
                            {ipo.series === 'DEBT' ? (
                              <span className="font-mono text-xs text-slate-400">N/A (Debt)</span>
                            ) : ipo.gmp > 0 || (ipo.hasGmpData && ipo.gmp < 0) ? (
                              <div className={`font-mono font-bold flex items-center gap-1.5 ${ipo.isAiPredictedGmp ? 'text-cyan-300' : 'text-purple-300'}`}>
                                <span>{ipo.gmp < 0 ? '-' : '+'}₹{Math.abs(ipo.gmp)} ({ipo.gmpPercent}%)</span>
                                {ipo.isAiPredictedGmp && (
                                  <span className="px-1 py-0.2 rounded text-[8px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                                    AI
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="font-mono text-xs text-slate-400">{ipo.hasGmpData === false ? '—' : '₹0 (Flat)'}</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 font-mono text-slate-300 text-[11px]">
                            <div>Allot: {ipo.allotmentDate || 'T+3 Days'}</div>
                            <div className="text-[10px] text-slate-400">List: {ipo.listingDate || 'Approaching'}</div>
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="py-3.5 px-4 font-mono font-semibold text-white">
                            {ipo.priceBand}
                          </td>
                          <td className="py-3.5 px-4">
                            {activeTab === 'open' ? (
                              <div className="font-mono">
                                <span className="text-cyan-300 font-bold block">{ipo.currentSubscription}x Total</span>
                                {ipo.series !== 'DEBT' && ipo.qibSubscription > 0 && (
                                  <span className="text-[10px] text-slate-400 block">QIB: {ipo.qibSubscription}x</span>
                                )}
                              </div>
                            ) : (
                              <div className="font-mono text-slate-300 text-[11px]">
                                {ipo.openDate} – {ipo.closeDate}
                              </div>
                            )}
                          </td>
                          <td className="py-3.5 px-4">
                            {ipo.series === 'DEBT' ? (
                              <span className="font-mono text-xs text-slate-400">N/A (Debt)</span>
                            ) : ipo.gmp > 0 || (ipo.hasGmpData && ipo.gmp < 0) ? (
                              <div className={`font-mono font-bold flex items-center gap-1.5 ${ipo.isAiPredictedGmp ? 'text-cyan-300' : 'text-purple-300'}`}>
                                <span>{ipo.gmp < 0 ? '-' : '+'}₹{Math.abs(ipo.gmp)} ({ipo.gmpPercent}%)</span>
                                {ipo.isAiPredictedGmp && (
                                  <span className="px-1 py-0.2 rounded text-[8px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                                    AI
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="font-mono text-xs text-slate-400">{ipo.hasGmpData === false ? '—' : '₹0 (Flat)'}</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-slate-300">
                            {(() => {
                              const rawPrices = String(ipo.priceBand || '').replace(/,/g, '').match(/\d+(?:\.\d+)?/g);
                              const parsedMax = rawPrices && rawPrices.length > 0 ? parseFloat(rawPrices[rawPrices.length - 1]) : 100;
                              const effectivePrice = Math.max(1, ipo.priceHigh || ipo.issuePrice || ipo.priceLow || parsedMax || 100);

                              const tblLot = ipo.series === 'DEBT' ? 1 : (ipo.lotSize && ipo.lotSize > 0 ? ipo.lotSize : 0); // 0 = unknown, shown as —
                              return (
                                <span className="font-mono font-medium block">
                                  {ipo.series === 'DEBT'
                                    ? `${tblLot} ${tblLot === 1 ? 'unit' : 'units'}`
                                    : tblLot ? `${tblLot} shares` : '—'}
                                </span>
                              );
                            })()}
                            <span className="text-[10px] text-slate-500 block">{ipo.issueSize}</span>
                          </td>
                        </>
                      )}

                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            onClick={() => onOpenDetails(ipo)}
                      onMouseEnter={() => prefetchForCard(ipo, 'details', prefetchSurface)}
                      onFocus={() => prefetchForCard(ipo, 'details', prefetchSurface)}
                            className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 text-[11px] font-medium transition cursor-pointer"
                          >
                            Details
                          </button>
                          {isListed ? (
                            <button
                              onClick={() => onOpenStockChart(ipo)}
                      onMouseEnter={() => prefetchForCard(ipo, 'chart', prefetchSurface)}
                      onFocus={() => prefetchForCard(ipo, 'chart', prefetchSurface)}
                              className="px-3 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-300 font-bold text-[11px] transition cursor-pointer flex items-center gap-1"
                            >
                              <TrendingUp className="w-3 h-3 text-cyan-400" />
                              <span>Live Chart</span>
                            </button>
                          ) : (
                            <>
                              <button
                                onClick={() => onOpenGmpTrend(ipo)}
                      onMouseEnter={() => prefetchForCard(ipo, 'gmp', prefetchSurface)}
                      onFocus={() => prefetchForCard(ipo, 'gmp', prefetchSurface)}
                                className="px-2.5 py-1 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 text-purple-300 text-[11px] font-medium transition cursor-pointer"
                              >
                                GMP
                              </button>
                              <button
                                onClick={() => onOpenStockChart(ipo)}
                      onMouseEnter={() => prefetchForCard(ipo, 'chart', prefetchSurface)}
                      onFocus={() => prefetchForCard(ipo, 'chart', prefetchSurface)}
                                className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 text-[11px] font-medium transition cursor-pointer"
                              >
                                Chart
                              </button>
                            </>
                          )}
                          {onAnalyzeAi && (
                            <button
                              onClick={() => onAnalyzeAi(ipo.symbol, ipo.companyName)}
                              className="px-2.5 py-1 rounded-lg bg-purple-600/20 hover:bg-purple-600/35 border border-purple-500/30 text-purple-300 text-[11px] font-semibold transition cursor-pointer flex items-center gap-1"
                              title="Analyze with AI DRHP RAG model"
                            >
                              <Sparkles className="w-3 h-3 text-purple-400" />
                              <span>DRHP</span>
                            </button>
                          )}
                          {isInAllotmentWindow(ipo, todayInIst()) && (
                            <Link
                              href={`/allotment/${encodeURIComponent(ipo.symbol)}`}
                              className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-[11px] font-semibold transition"
                            >
                              Allotment
                            </Link>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {filteredIpos.length > visibleCount && (
        <div className="flex justify-center pt-2">
          <button
            type="button"
            onClick={() => setShown({ key: filterKey, count: visibleCount + PAGE_SIZE })}
            className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 text-xs font-semibold transition cursor-pointer"
          >
            Show {Math.min(PAGE_SIZE, filteredIpos.length - visibleCount)} more ({filteredIpos.length - visibleCount} remaining)
          </button>
        </div>
      )}
    </div>
  );
};

/** Memoized: opening a modal or other page state changes no longer redraw every card. */
export const IpoCategoriesTabs = React.memo(IpoCategoriesTabsView);
