'use client';

import React from 'react';
import type { LiveMarketIpoItem } from '@/types/liveMarket';

/** DRHP analyst rating out of 10 (4-factor checklist on the RHP/DRHP), as text coloured by verdict. */
export function DrhpRatingBadge({ rating, compact = false }: { rating?: LiveMarketIpoItem['drhpRating']; compact?: boolean }) {
  if (!rating) return null;
  const tone =
    rating.verdict === 'APPLY' ? 'text-emerald-400' : rating.verdict === 'AVOID' ? 'text-rose-400' : 'text-amber-400';
  return (
    <span
      className={`text-xs ${tone}`}
      title={`${rating.verdictLabel} — DRHP analyst rating from the ${rating.documentKind ?? 'offer document'} (${new Date(rating.analysedAt).toLocaleDateString('en-IN')})`}
    >
      {compact ? `${rating.score.toFixed(1)}/10` : `DRHP ${rating.score.toFixed(1)}/10`}
    </span>
  );
}
