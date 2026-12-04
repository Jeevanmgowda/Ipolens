'use client';

import React, { useEffect, useState } from 'react';

interface IndexQuote {
  ltp: number;
  change: number;
  changePercent: number;
}

const INDICES: Array<{ key: string; label: string; hideOnMobile?: boolean }> = [
  { key: 'NIFTY', label: 'NIFTY 50' },
  { key: 'SENSEX', label: 'SENSEX', hideOnMobile: true },
];

const REFRESH_MS = 60_000;

/**
 * Index values from /api/market/quote (exchange data via the market-data service,
 * delayed up to ~15 minutes). Shows "—" when no data is available, never a made-up value.
 */
export function MarketIndexTicker() {
  const [quotes, setQuotes] = useState<Record<string, IndexQuote | undefined>>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/market/quote?symbols=${INDICES.map((i) => i.key).join(',')}`, { cache: 'no-store' });
        const json = await res.json();
        if (!cancelled && json?.success && json.quotes) setQuotes(json.quotes);
      } catch {
        // keep last values
      } finally {
        if (!cancelled) setLoaded(true);
      }
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const fmt = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <div className="flex min-w-0 items-center gap-4 overflow-x-auto no-scrollbar py-1" aria-label="Market indices (delayed)">
      {INDICES.map((idx, i) => {
        const q = quotes[idx.key];
        const up = (q?.change ?? 0) >= 0;
        return (
          <React.Fragment key={idx.key}>
            {i > 0 && <div className={`h-3 w-px shrink-0 bg-white/10 ${idx.hideOnMobile ? 'hidden sm:block' : ''}`} aria-hidden="true" />}
            <div className={`${idx.hideOnMobile ? 'hidden sm:flex' : 'flex'} shrink-0 items-center gap-1.5 font-mono`}>
              <span className="font-medium text-slate-400">{idx.label}</span>
              {q && Number.isFinite(q.ltp) && q.ltp > 0 ? (
                <>
                  <span className="font-semibold text-slate-200">{fmt(q.ltp)}</span>
                  <span className={`font-medium ${up ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {up ? '+' : ''}
                    {q.changePercent.toFixed(2)}%
                  </span>
                </>
              ) : (
                <span className="text-slate-500" title={loaded ? 'Index data unavailable' : 'Loading'}>
                  —
                </span>
              )}
            </div>
          </React.Fragment>
        );
      })}
      <span className="hidden shrink-0 text-[11px] text-slate-500 lg:inline">Delayed</span>
    </div>
  );
}
