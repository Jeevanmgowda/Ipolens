'use client';

import React from 'react';
import { CalendarClock } from 'lucide-react';
import type { LiveMarketIpoItem } from '@/types/liveMarket';
import { LiveGmpTrendChart } from './LiveGmpTrendChart';

/**
 * Chart for an IPO that is not trading yet: exchange candles only exist from the listing day,
 * so this shows the recorded grey-market premium trend (implied listing price) instead.
 */
export function PreListingChart({ ipo }: { ipo: LiveMarketIpoItem }) {
  const listing = ipo.listingDate && ipo.listingDate !== 'TBD' ? ipo.listingDate : null;
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3 p-3 rounded-xl bg-cyan-500/5 border border-cyan-500/20 text-xs text-slate-300">
        <CalendarClock className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
        <p>
          {ipo.companyName} is not trading yet, so there is no price chart.
          {listing ? ` Exchange candles start on the listing day (${listing}).` : ' Exchange candles start on the listing day.'}{' '}
          Below is the {ipo.isAiPredictedGmp ? 'estimated' : 'recorded'} grey-market premium (GMP) trend and the listing price it implies.
        </p>
      </div>
      <LiveGmpTrendChart
        symbol={ipo.symbol}
        companyName={ipo.companyName}
        baseGmp={ipo.gmp ?? 0}
        issuePrice={ipo.priceHigh || ipo.priceLow || 0}
      />
    </div>
  );
}
