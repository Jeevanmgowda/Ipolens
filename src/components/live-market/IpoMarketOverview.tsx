'use client';

import React from 'react';
import { LiveMarketIpoItem, LiveMarketOverviewResponse } from '@/types/liveMarket';
import { IpoLogo } from '@/components/ui/IpoLogo';

interface IpoMarketOverviewProps {
  overview?: {
    upcomingCount: number;
    openCount: number;
    closingSoonCount: number;
    recentlyListedCount: number;
    totalTrackedCount: number;
  };
  data?: LiveMarketOverviewResponse | null;
  loading?: boolean;
  topGainer?: LiveMarketIpoItem;
  topSubscribed?: LiveMarketIpoItem;
  topGmp?: LiveMarketIpoItem;
  onSelectIpo?: (ipo: LiveMarketIpoItem) => void;
}

export const IpoMarketOverview: React.FC<IpoMarketOverviewProps> = ({
  overview,
  data,
  loading = false,
  topGainer,
  topSubscribed,
  topGmp,
  onSelectIpo,
}) => {
  const activeOverview = overview || data?.overview || {
    upcomingCount: 0,
    openCount: 0,
    closingSoonCount: 0,
    recentlyListedCount: 0,
    totalTrackedCount: 0,
  };

  const activeTopGainer = topGainer || data?.topGainer;
  const activeTopSubscribed = topSubscribed || data?.topSubscribed;
  const activeTopGmp = topGmp || data?.topGmp;
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {[
          { label: 'Open now', value: activeOverview.openCount, note: 'Accepting bids' },
          { label: 'Upcoming', value: activeOverview.upcomingCount, note: 'Dates announced' },
          { label: 'Closing soon', value: activeOverview.closingSoonCount, note: 'Within 24 hours' },
          { label: 'Recently listed', value: activeOverview.recentlyListedCount, note: 'Quotes may be delayed' },
          { label: 'Tracked', value: activeOverview.totalTrackedCount, note: 'Mainboard and SME' },
        ].map(({ label, value, note }, i) => (
          <div
            key={label}
            className={`rounded-xl border border-white/10 bg-surface p-4 ${i === 4 ? 'col-span-2 sm:col-span-1' : ''}`}
          >
            <dt className="text-xs text-slate-400">{label}</dt>
            <dd className="mt-1.5 font-mono text-2xl font-semibold text-white">{loading ? '–' : value}</dd>
            <dd className="mt-1 text-[11px] text-slate-500">{note}</dd>
          </div>
        ))}
      </dl>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {loading &&
          ['gainer', 'subscribed', 'gmp'].map((key) => (
            <div key={key} aria-hidden="true" className="h-[86px] animate-pulse rounded-xl border border-white/10 bg-slate-900/40" />
          ))}
        {!loading && activeTopGainer && (
          <button
            type="button"
            onClick={() => onSelectIpo?.(activeTopGainer)}
            className="w-full text-left p-3.5 rounded-xl border border-white/10 bg-surface flex items-center justify-between gap-3 cursor-pointer hover:border-white/20 transition"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <IpoLogo symbol={activeTopGainer.symbol} companyName={activeTopGainer.companyName} size="sm" />
              <div className="space-y-0.5 min-w-0">
                <span className="text-[11px] text-slate-400 flex items-center gap-1">
                  Top gainer today
                </span>
                <p className="font-semibold text-white text-sm truncate">
                  {activeTopGainer.companyName || activeTopGainer.symbol}
                </p>
                <span className={`font-mono font-semibold text-xs block ${(activeTopGainer.dayChangePercent || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {(activeTopGainer.dayChangePercent || 0) >= 0 ? '+' : ''}{activeTopGainer.dayChangePercent}% today
                </span>
              </div>
            </div>
            <div className="text-right shrink-0">
              <span className="font-mono text-xs font-semibold text-white block">
                ₹{(activeTopGainer.currentPrice || activeTopGainer.listingPrice || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
              <span className={`text-[11px] font-mono block ${(activeTopGainer.dayChange || 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                {(activeTopGainer.dayChange || 0) >= 0 ? '+' : ''}₹{(activeTopGainer.dayChange || 0).toFixed(2)}
              </span>
              {(activeTopGainer.previousClose || activeTopGainer.issuePrice) && (
                <span className="text-[11px] text-slate-400 font-mono block">
                  Close: ₹{(activeTopGainer.previousClose || activeTopGainer.issuePrice || 0).toFixed(2)}
                </span>
              )}
            </div>
          </button>
        )}

        {!loading && activeTopSubscribed && (
          <button
            type="button"
            onClick={() => onSelectIpo?.(activeTopSubscribed)}
            className="w-full text-left p-3.5 rounded-xl border border-white/10 bg-surface flex items-center justify-between gap-3 cursor-pointer hover:border-white/20 transition"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <IpoLogo symbol={activeTopSubscribed.symbol} companyName={activeTopSubscribed.companyName} size="sm" />
              <div className="space-y-0.5 min-w-0">
                <span className="text-[11px] text-slate-400 flex items-center gap-1">
                  Most subscribed
                </span>
                <p className="font-semibold text-white text-sm truncate">
                  {activeTopSubscribed.companyName || activeTopSubscribed.symbol}
                </p>
                <span className="font-mono text-xs text-slate-300 block">
                  {activeTopSubscribed.currentSubscription}x subscribed
                </span>
              </div>
            </div>
            <div className="text-right shrink-0">
              <span className="text-[11px] text-slate-400">
                {activeTopSubscribed.qibSubscription > 0
                  ? `QIB: ${activeTopSubscribed.qibSubscription}x`
                  : activeTopSubscribed.retailSubscription > 0
                  ? `Retail: ${activeTopSubscribed.retailSubscription}x`
                  : `${activeTopSubscribed.currentSubscription}x subscribed`}
              </span>
            </div>
          </button>
        )}

        {!loading && activeTopGmp && (
          <button
            type="button"
            onClick={() => onSelectIpo?.(activeTopGmp)}
            className="w-full text-left p-3.5 rounded-xl border border-white/10 bg-surface flex items-center justify-between gap-3 cursor-pointer hover:border-white/20 transition"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <IpoLogo symbol={activeTopGmp.symbol} companyName={activeTopGmp.companyName} size="sm" />
              <div className="space-y-0.5 min-w-0">
                <span className="text-[11px] text-slate-400 flex items-center gap-1">
                  <span>Highest GMP</span>
                </span>
                <p className="font-semibold text-white text-sm truncate">
                  {activeTopGmp.companyName || activeTopGmp.symbol}
                </p>
                <span className="font-mono text-xs text-emerald-400 block">
                  +{activeTopGmp.gmpPercent}% premium
                </span>
              </div>
            </div>
            <div className="text-right shrink-0">
              <span className="font-mono text-xs font-semibold text-white block">+₹{activeTopGmp.gmp}</span>
              <span className="text-[11px] text-slate-400 font-mono">
                {activeTopGmp.isAiPredictedGmp ? 'Model estimate' : 'Unofficial GMP'}
              </span>
            </div>
          </button>
        )}
      </div>
    </div>
  );
};
