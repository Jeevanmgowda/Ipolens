'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Star, Plus, RefreshCw } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/ui/Toast';
import { autoRefreshEnabled } from '@/lib/client/preferences';
import type { WatchlistEntry } from '@/lib/services/watchlist-details.service';

const REFRESH_MS = 60_000;

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number, suffix = '') => `${n >= 0 ? '+' : ''}${n.toFixed(2)}${suffix}`;

/** "5 Dec, 3:29 PM" in IST. */
const istTime = (iso: string | null | undefined) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
};

const istDate = (ymd: string | null) =>
  ymd ? new Date(`${ymd}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : null;

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === 'Open'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
      : status === 'Upcoming'
      ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
      : 'bg-white/5 text-slate-300 border-white/10';
  return <span className={`text-[11px] px-2 py-0.5 rounded border ${tone}`}>{status}</span>;
}

function Metric({ label, value, sub, tone }: { label: string; value: string; sub?: string | null; tone?: string }) {
  return (
    <div>
      <span className="block text-[11px] text-slate-400">{label}</span>
      <span className={`text-sm font-semibold tabular-nums ${tone ?? 'text-white'}`}>{value}</span>
      {sub && <div className="mt-0.5 text-[11px] text-slate-400">{sub}</div>}
    </div>
  );
}

function WatchlistCard({ item, onRemove }: { item: WatchlistEntry; onRemove: (symbol: string) => void }) {
  const { ipo, quote } = item;
  const changeTone = quote ? (quote.changePercent >= 0 ? 'text-emerald-400' : 'text-rose-400') : undefined;

  let left: React.ReactNode;
  let right: React.ReactNode;
  if (quote) {
    left = (
      <Metric
        label="Last price"
        value={inr(quote.ltp)}
        sub={`${signed(quote.change)} (${signed(quote.changePercent, '%')}) today`}
        tone={undefined}
      />
    );
    right =
      ipo?.issuePrice && item.gainSinceIssuePct !== null ? (
        <Metric
          label="Since IPO"
          value={signed(item.gainSinceIssuePct, '%')}
          sub={`Issue price ${inr(ipo.issuePrice)}`}
          tone={item.gainSinceIssuePct >= 0 ? 'text-emerald-400' : 'text-rose-400'}
        />
      ) : (
        <Metric label="Day change" value={signed(quote.changePercent, '%')} tone={changeTone} />
      );
  } else if (ipo) {
    left = (
      <Metric
        label="Price band"
        value={ipo.priceBand || (ipo.issuePrice ? inr(ipo.issuePrice) : '—')}
        sub={
          ipo.status === 'Upcoming' && ipo.openDate
            ? `Opens ${istDate(ipo.openDate)}`
            : ipo.status === 'Open' && ipo.closeDate
            ? `Closes ${istDate(ipo.closeDate)}`
            : ipo.listingDate
            ? `Lists ${istDate(ipo.listingDate)}`
            : null
        }
      />
    );
    right =
      ipo.gmp !== null ? (
        <Metric
          label={ipo.gmpIsEstimate ? 'GMP (model estimate)' : 'GMP (unofficial)'}
          value={`${ipo.gmp >= 0 ? '+' : '−'}₹${Math.abs(ipo.gmp)}`}
          sub={[
            ipo.gmpPercent !== null ? `${signed(ipo.gmpPercent, '%')} on issue` : null,
            istTime(ipo.gmpUpdatedAt),
          ]
            .filter(Boolean)
            .join(' · ')}
          tone={ipo.gmp >= 0 ? 'text-amber-400' : 'text-rose-400'}
        />
      ) : (
        <Metric label="Subscription" value={ipo.subscription ? `${ipo.subscription.toFixed(2)}x` : '—'} />
      );
  } else {
    left = <Metric label="Last price" value="—" sub="No market data for this symbol" />;
    right = null;
  }

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-surface p-5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-base font-semibold text-white">{item.symbol}</span>
            {ipo && <StatusBadge status={ipo.status} />}
          </div>
          {item.companyName && <p className="mt-1 truncate text-xs text-slate-400">{item.companyName}</p>}
        </div>
        <button
          onClick={() => onRemove(item.symbol)}
          title="Remove from watchlist"
          aria-label={`Remove ${item.symbol} from watchlist`}
          className="rounded-lg p-1.5 text-amber-400 transition-colors hover:bg-white/5"
        >
          <Star className="h-4 w-4 fill-amber-400" />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 rounded-xl border border-white/5 bg-canvas p-3">
        {left}
        {right && <div className="border-l border-white/10 pl-3">{right}</div>}
      </div>

      {quote && (
        <p className="text-[11px] text-slate-500">
          {quote.provider === 'upstox' ? 'Upstox' : 'Yahoo Finance'} · {istTime(quote.asOf)} · may be delayed
        </p>
      )}
    </div>
  );
}

/** Saved symbols with their IPO record and a delayed exchange quote, refreshed every minute. */
export const WatchlistView: React.FC = () => {
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const toast = useToast();
  const [items, setItems] = useState<WatchlistEntry[]>([]);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [newSymbol, setNewSymbol] = useState('');
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetch('/api/market/watchlist?details=1', { cache: 'no-store' });
      const json = await res.json();
      if (json.success && Array.isArray(json.items)) {
        setItems(json.items);
        setAsOf(json.asOf ?? null);
      }
    } catch (err) {
      console.error('Failed to load watchlist:', err);
    } finally {
      setRefreshing(false);
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads server data when mounted and refreshes it every minute
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && autoRefreshEnabled()) void load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [isAuthenticated, load]);

  const save = async (symbol: string, action: 'add' | 'remove') => {
    const res = await fetch('/api/market/watchlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol, action }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success) throw new Error(json.error || 'Request failed');
    return json as { watchlisted: boolean };
  };

  const handleRemove = async (symbol: string) => {
    const before = items;
    setItems((prev) => prev.filter((i) => i.symbol !== symbol));
    try {
      await save(symbol, 'remove');
      const undo = async () => {
        try {
          await save(symbol, 'add');
          await load();
        } catch {
          toast.error(`Could not add ${symbol} back.`);
        }
      };
      toast.success(`${symbol} removed from your watchlist.`, { action: { label: 'Undo', onClick: undo }, durationMs: 6000 });
    } catch {
      setItems(before);
      toast.error(`Could not remove ${symbol}.`);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const sym = newSymbol.trim().toUpperCase();
    if (!sym) return;
    if (!/^[A-Z0-9&._-]{1,20}$/.test(sym)) {
      toast.error('Enter an NSE symbol, for example SWIGGY.');
      return;
    }
    if (items.some((i) => i.symbol === sym)) {
      toast.info(`${sym} is already on your watchlist.`);
      setNewSymbol('');
      return;
    }
    setAdding(true);
    try {
      await save(sym, 'add');
      setNewSymbol('');
      await load();
    } catch (err) {
      toast.error((err as Error).message || `Could not add ${sym}.`);
    } finally {
      setAdding(false);
    }
  };

  if (!authLoading && !isAuthenticated) {
    return (
      <div className="rounded-2xl border border-white/10 bg-surface p-8 text-center">
        <Star className="mx-auto h-6 w-6 text-slate-500" aria-hidden="true" />
        <h3 className="mt-3 text-base font-semibold text-white">Watchlist</h3>
        <p className="mt-1 text-sm text-slate-400">Sign in to follow IPOs and listed stocks.</p>
        <Link href="/signin" className="mt-4 inline-block rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-black hover:bg-cyan-400">
          Sign in
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-start justify-between gap-4 rounded-2xl border border-white/10 bg-surface p-5 md:flex-row md:items-center">
        <div>
          <h3 className="flex items-center gap-2 text-base font-semibold text-white">
            <Star className="h-5 w-5 text-amber-400" aria-hidden="true" />
            Watchlist
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            {asOf ? `Updated ${istTime(asOf)}` : 'IPOs and listed stocks you follow'}
            {asOf && ' · refreshes every minute'}
          </p>
        </div>

        <form onSubmit={handleAdd} className="flex w-full items-center gap-2 sm:w-auto">
          <input
            type="text"
            placeholder="NSE symbol"
            aria-label="NSE symbol to add"
            value={newSymbol}
            onChange={(e) => setNewSymbol(e.target.value)}
            className="w-full rounded-lg border border-white/15 bg-canvas px-3 py-1.5 font-mono text-xs text-white placeholder:font-sans focus:border-cyan-500 focus:outline-none sm:w-44"
          />
          <button
            type="submit"
            disabled={adding}
            className="flex shrink-0 items-center gap-1 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-black transition-colors hover:bg-cyan-400 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add
          </button>
          <button
            type="button"
            onClick={() => void load()}
            disabled={refreshing}
            title="Refresh"
            aria-label="Refresh watchlist"
            className="rounded-lg border border-white/10 p-1.5 text-slate-300 transition-colors hover:bg-white/5 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </form>
      </div>

      {!loaded ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-40 animate-pulse rounded-2xl border border-white/5 bg-surface" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-surface p-8 text-center text-sm text-slate-400">
          Your watchlist is empty. Add a symbol above, or star an IPO on the radar.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => (
            <WatchlistCard key={item.symbol} item={item} onRemove={handleRemove} />
          ))}
        </div>
      )}
    </div>
  );
};
