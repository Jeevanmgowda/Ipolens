'use client';

import React from 'react';
import type { LiveMarketIpoItem } from '@/types/liveMarket';

/** DRHP analyst rating out of 10 (4-factor checklist on the RHP/DRHP), coloured by verdict. */
export function DrhpRatingBadge({ rating, compact = false }: { rating?: LiveMarketIpoItem['drhpRating']; compact?: boolean }) {
  if (!rating) return null;
  const tone =
    rating.verdict === 'APPLY'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
      : rating.verdict === 'AVOID'
        ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
        : 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold ${tone}`}
      title={`${rating.verdictLabel} — DRHP analyst rating from the ${rating.documentKind ?? 'offer document'} (${new Date(rating.analysedAt).toLocaleDateString('en-IN')})`}
    >
      {compact ? `${rating.score.toFixed(1)}/10` : `DRHP ${rating.score.toFixed(1)}/10`}
    </span>
  );
}
