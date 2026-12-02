'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AnchorLockInRecord, AnchorTranche, OverhangRisk } from '@/services/anchorLockInService';
import { Lock, Unlock, AlertTriangle, CheckCircle2, RefreshCw, TrendingUp, TrendingDown } from 'lucide-react';

type View = 'UPCOMING' | 'RELEASED' | 'ALL';

function nseOpenNow(): boolean {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return ist.getUTCDay() >= 1 && ist.getUTCDay() <= 5 && mins >= 555 && mins <= 930;
}

const cr = (n: number | null) => (n === null ? '—' : `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr`);
const lakh = (n: number | null) => (n === null ? 'Allocation not disclosed yet' : `${(n / 100000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} Lakh shs`);

const RISK_STYLE: Record<OverhangRisk, string> = {
  HIGH: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  MEDIUM: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  LOW: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  RELEASED: 'bg-slate-500/20 text-slate-300 border-slate-500/40',
};

function TrancheCell({ label, t, accent, icon }: { label: string; t: AnchorTranche; accent: string; icon: React.ReactNode }) {
  const badge = t.status === 'EXPIRED' ? 'Unlocked' : t.daysRemaining === 0 ? 'Today' : `${t.daysRemaining}d left`;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-slate-400 flex items-center gap-1">
          {icon} {label}
        </span>
        <span className={`font-semibold text-[10px] uppercase ${t.status === 'EXPIRED' ? 'text-slate-500' : t.status === 'IMMINENT' ? 'text-amber-300' : accent}`}>{badge}</span>
      </div>
      <div className="font-bold text-white text-xs">{cr(t.valueCr)}</div>
      <div className="text-[10px] text-slate-500 font-mono">
        {lakh(t.sharesUnlocked)} ({t.expiryDate})
      </div>
    </div>
  );
}

export const AnchorLockInTracker: React.FC = () => {
  const [records, setRecords] = useState<AnchorLockInRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [view, setView] = useState<View>('UPCOMING');
  const [selectedSymbol, setSelectedSymbol] = useState('ALL');
  const inFlight = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    inFlight.current?.abort();
    const ctrl = new AbortController();
    inFlight.current = ctrl;
    setRefreshing(true);
    try {
      const res = await fetch('/api/ipos/anchor-lockin', { signal: ctrl.signal, cache: 'no-store' });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !Array.isArray(json.data)) throw new Error(json?.error || 'Could not load the anchor lock-in schedule.');
      setRecords(json.data);
      setAsOf(json.asOf ?? new Date().toISOString());
      setError(null);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setError((err as Error).message || 'Could not load the anchor lock-in schedule.');
    } finally {
      if (inFlight.current === ctrl) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  // Live: every minute while NSE is open (prices move), every 5 minutes otherwise; refresh on return to the tab.
  useEffect(() => {
    const first = setTimeout(load, 0);
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(async () => {
        if (document.visibilityState === 'visible') await load();
        schedule();
      }, nseOpenNow() ? 60_000 : 300_000);
    };
    schedule();
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(first);
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      inFlight.current?.abort();
    };
  }, [load]);

  const inView = useMemo(
    () => records.filter((r) => (view === 'ALL' ? true : view === 'RELEASED' ? r.supplyRiskLevel === 'RELEASED' : r.supplyRiskLevel !== 'RELEASED')),
    [records, view]
  );
  const displayed = selectedSymbol === 'ALL' ? inView : inView.filter((r) => r.symbol === selectedSymbol);
  const upcomingCount = records.filter((r) => r.supplyRiskLevel !== 'RELEASED').length;

  return (
    <div className="p-6 rounded-2xl bg-gradient-to-br from-slate-900/90 via-slate-950 to-slate-900/90 border border-white/10 shadow-2xl space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-purple-500/20 text-purple-300 border border-purple-500/30 flex items-center gap-1">
              <Lock className="w-3 h-3 text-purple-400" />
              SEBI Statutory Regulatory Rule
            </span>
            <span className="text-[11px] text-slate-400">30-Day & 90-Day Anchor Release Window</span>
          </div>
          <h3 className="text-base font-bold text-white tracking-wide">Anchor Investor Lock-In Expiry Tracker</h3>
          <p className="text-xs text-slate-400 mt-1 max-w-2xl leading-relaxed">
            50% of anchor shares unlock 30 days after allotment and the rest after 90 days. Dates and anchor allocations come from the IPO
            data feed; values use the latest exchange price once listed (else the issue price).
          </p>
          <p className="text-[10px] text-slate-500 mt-1 flex items-center gap-1.5">
            <span className={`inline-block w-1.5 h-1.5 rounded-full ${error ? 'bg-rose-400' : 'bg-emerald-400 animate-pulse'}`} />
            {asOf ? `Updated ${new Date(asOf).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : 'Loading…'}
            {' · '}
            {nseOpenNow() ? 'refreshes every minute' : 'refreshes every 5 minutes'}
            {' · prices delayed up to ~15 min'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <select
            aria-label="Which lock-ins to show"
            value={view}
            onChange={(e) => {
              setView(e.target.value as View);
              setSelectedSymbol('ALL');
            }}
            className="px-3 py-1.5 rounded-xl bg-slate-900 border border-white/15 text-xs text-white focus:outline-none focus:border-cyan-500 cursor-pointer"
          >
            <option value="UPCOMING">Upcoming unlocks ({upcomingCount})</option>
            <option value="RELEASED">Recently released ({records.length - upcomingCount})</option>
            <option value="ALL">All ({records.length})</option>
          </select>
          <select
            aria-label="Filter by IPO"
            value={selectedSymbol}
            onChange={(e) => setSelectedSymbol(e.target.value)}
            className="px-3 py-1.5 rounded-xl bg-slate-900 border border-white/15 text-xs text-white focus:outline-none focus:border-cyan-500 cursor-pointer max-w-[12rem]"
          >
            <option value="ALL">All IPOs ({inView.length})</option>
            {inView.map((r) => (
              <option key={r.symbol} value={r.symbol}>
                {r.symbol} - {r.companyName}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => load()}
            aria-label="Refresh"
            className="p-1.5 rounded-xl border border-white/15 text-slate-300 hover:text-white hover:border-cyan-500"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2].map((i) => (
            <div key={i} className="h-44 rounded-2xl bg-slate-900/40 border border-white/5 animate-pulse" />
          ))}
        </div>
      ) : error && !records.length ? (
        <div className="p-6 rounded-xl border border-rose-500/30 bg-rose-500/10 text-sm text-rose-200 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => load()} className="text-xs underline">
            Try again
          </button>
        </div>
      ) : !displayed.length ? (
        <div className="p-6 rounded-xl border border-white/10 text-sm text-slate-400">No anchor lock-ins in this view right now.</div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {displayed.map((item) => (
            <div key={item.symbol} className="p-5 rounded-2xl glass-card border border-white/10 hover:border-white/20 transition flex flex-col justify-between space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-sm text-white">{item.companyName}</span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-white/5 text-cyan-300 border border-white/10">{item.symbol}</span>
                    {item.series === 'SME' && <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 text-slate-300 border border-white/10">SME</span>}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>{item.status === 'Listed' ? 'Listed' : `${item.status}, lists`}: {item.listingDate ?? '—'}</span>
                    <span>•</span>
                    <span>Total Anchor: {cr(item.totalAnchorValueCr)}</span>
                    {item.issuePrice !== null && (
                      <>
                        <span>•</span>
                        <span>Anchor price ₹{item.issuePrice}</span>
                      </>
                    )}
                    {item.currentPrice !== null && (
                      <span className={`flex items-center gap-1 ${(item.anchorGainPct ?? 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                        {(item.anchorGainPct ?? 0) >= 0 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}₹{item.currentPrice} (
                        {(item.anchorGainPct ?? 0) >= 0 ? '+' : ''}
                        {item.anchorGainPct}%)
                      </span>
                    )}
                  </div>
                </div>

                <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider border flex items-center gap-1 shrink-0 ${RISK_STYLE[item.supplyRiskLevel]}`}>
                  {item.supplyRiskLevel === 'HIGH' || item.supplyRiskLevel === 'MEDIUM' ? <AlertTriangle className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                  {item.supplyRiskLevel === 'RELEASED' ? 'Fully unlocked' : `${item.supplyRiskLevel} Overhang Risk`}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 p-3 rounded-xl bg-slate-950/60 border border-white/5 text-xs">
                <TrancheCell label="30-Day (50%)" t={item.anchor30Day} accent="text-cyan-400" icon={<Unlock className="w-3 h-3 text-cyan-400" />} />
                <div className="border-l border-white/10 pl-3">
                  <TrancheCell label="90-Day (50%)" t={item.anchor90Day} accent="text-purple-400" icon={<Lock className="w-3 h-3 text-purple-400" />} />
                </div>
              </div>

              <div className="text-[11px] text-slate-400">{item.supplyRiskNotice}</div>
            </div>
          ))}
        </div>
      )}
      <p className="text-[10px] text-slate-500">Educational only, not investment advice. Overhang risk is a simple rule on unlock size, timing and the anchors&apos; profit.</p>
    </div>
  );
};
