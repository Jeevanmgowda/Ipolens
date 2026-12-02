'use client';

import React from 'react';
import {
  Calendar,
  Flame,
  Clock,
  TrendingUp,
  Layers,
  BarChart2,
  Award,
} from 'lucide-react';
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
          { label: 'Open now', value: activeOverview.openCount, note: 'Accepting bids', Icon: Flame, tone: 'text-emerald-400' },
          { label: 'Upcoming', value: activeOverview.upcomingCount, note: 'Dates announced', Icon: Calendar, tone: 'text-slate-400' },
          { label: 'Closing soon', value: activeOverview.closingSoonCount, note: 'Within 24 hours', Icon: Clock, tone: 'text-rose-400' },
          { label: 'Recently listed', value: activeOverview.recentlyListedCount, note: 'Quotes may be delayed', Icon: TrendingUp, tone: 'text-slate-400' },
          { label: 'Tracked', value: activeOverview.totalTrackedCount, note: 'Mainboard and SME', Icon: Layers, tone: 'text-slate-400' },
        ].map(({ label, value, note, Icon, tone }, i) => (
          <div
            key={label}
            className={`rounded-xl border border-white/10 bg-surface p-4 ${i === 4 ? 'col-span-2 sm:col-span-1' : ''}`}
          >
            <dt className="flex items-center justify-between text-xs font-medium text-slate-400">
              {label}
              <Icon className={`h-4 w-4 ${tone}`} aria-hidden="true" />
            </dt>
            <dd className="mt-2 font-mono text-2xl font-semibold text-white sm:text-3xl">{loading ? '–' : value}</dd>
            <dd className="mt-1 text-[11px] text-slate-500">{note}</dd>
          </div>
        ))}
      </dl>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {activeTopGainer && (
          <button
            type="button"
            onClick={() => onSelectIpo?.(activeTopGainer)}
            className="w-full text-left p-3.5 rounded-xl border border-white/10 bg-surface flex items-center justify-between gap-3 cursor-pointer hover:border-white/20 transition"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <IpoLogo symbol={activeTopGainer.symbol} companyName={activeTopGainer.companyName} size="sm" />
              <div className="space-y-0.5 min-w-0">
                <span className="text-[11px] text-slate-400 font-medium flex items-center gap-1">
                  <Award className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  Top gainer today
                </span>
                <p className="font-semibold text-white text-sm truncate">
                  {activeTopGainer.companyName || activeTopGainer.symbol}
                </p>
                <span className={`font-mono font-bold text-xs block ${(activeTopGainer.dayChangePercent || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {(activeTopGainer.dayChangePercent || 0) >= 0 ? '+' : ''}{activeTopGainer.dayChangePercent}% today
                </span>
              </div>
            </div>
            <div className="text-right shrink-0">
              <span className="font-mono text-xs font-bold text-white block">
                ₹{(activeTopGainer.currentPrice || activeTopGainer.listingPrice || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
              <span className={`text-[10px] font-mono block ${(activeTopGainer.dayChange || 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                {(activeTopGainer.dayChange || 0) >= 0 ? '+' : ''}₹{(activeTopGainer.dayChange || 0).toFixed(2)}
              </span>
              {(activeTopGainer.previousClose || activeTopGainer.issuePrice) && (
                <span className="text-[9px] text-slate-400 font-mono block">
                  Close: ₹{(activeTopGainer.previousClose || activeTopGainer.issuePrice || 0).toFixed(2)}
                </span>
              )}
            </div>
          </button>
        )}

        {activeTopSubscribed && (
          <button
            type="button"
            onClick={() => onSelectIpo?.(activeTopSubscribed)}
            className="w-full text-left p-3.5 rounded-xl border border-white/10 bg-surface flex items-center justify-between gap-3 cursor-pointer hover:border-white/20 transition"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <IpoLogo symbol={activeTopSubscribed.symbol} companyName={activeTopSubscribed.companyName} size="sm" />
              <div className="space-y-0.5 min-w-0">
                <span className="text-[11px] text-slate-400 font-medium flex items-center gap-1">
                  <BarChart2 className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                  Most subscribed
                </span>
                <p className="font-semibold text-white text-sm truncate">
                  {activeTopSubscribed.companyName || activeTopSubscribed.symbol}
                </p>
                <span className="font-mono font-bold text-xs text-cyan-300 block">
                  {activeTopSubscribed.currentSubscription}x subscribed
                </span>
              </div>
            </div>
            <div className="text-right shrink-0">
              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                {activeTopSubscribed.qibSubscription > 0
                  ? `QIB: ${activeTopSubscribed.qibSubscription}x`
                  : activeTopSubscribed.retailSubscription > 0
                  ? `Retail: ${activeTopSubscribed.retailSubscription}x`
                  : `${activeTopSubscribed.currentSubscription}x subscribed`}
              </span>
            </div>
          </button>
        )}

        {activeTopGmp && (
          <button
            type="button"
            onClick={() => onSelectIpo?.(activeTopGmp)}
            className="w-full text-left p-3.5 rounded-xl border border-white/10 bg-surface flex items-center justify-between gap-3 cursor-pointer hover:border-white/20 transition"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <IpoLogo symbol={activeTopGmp.symbol} companyName={activeTopGmp.companyName} size="sm" />
              <div className="space-y-0.5 min-w-0">
                <span className="text-[11px] text-slate-400 font-medium flex items-center gap-1">
                  <Flame className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                  <span>Highest GMP</span>
                  {activeTopGmp.isAiPredictedGmp && (
                    <span className="px-1 py-0.2 rounded text-[8px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                      Estimated
                    </span>
                  )}
                </span>
                <p className="font-semibold text-white text-sm truncate">
                  {activeTopGmp.companyName || activeTopGmp.symbol}
                </p>
                <span className="font-mono font-bold text-xs text-purple-300 block">
                  +{activeTopGmp.gmpPercent}% premium
                </span>
              </div>
            </div>
            <div className="text-right shrink-0">
              <span className="font-mono text-xs font-bold text-purple-300 block">+₹{activeTopGmp.gmp}</span>
              <span className="text-[10px] text-slate-400 font-mono">
                {activeTopGmp.isAiPredictedGmp ? 'Model estimate' : 'Unofficial GMP'}
              </span>
            </div>
          </button>
        )}
      </div>
    </div>
  );
};
