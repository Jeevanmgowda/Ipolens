'use client';

import React, { useState } from 'react';
import {
  RefreshCw,
  Clock,
  Bell,
  CheckCircle2,
  AlertTriangle,
  Flame,
  TrendingUp,
  X,
} from 'lucide-react';
import { MarketStatus, ConnectionStatus, MarketAlertItem } from '@/types/liveMarket';

interface LiveMarketHeaderProps {
  marketStatus: MarketStatus;
  connectionStatus: ConnectionStatus;
  lastUpdated: string;
  isRefreshing: boolean;
  onRefresh: () => void;
  isMock?: boolean;
  alerts?: MarketAlertItem[];
}

export const LiveMarketHeader: React.FC<LiveMarketHeaderProps> = ({
  marketStatus,
  connectionStatus,
  lastUpdated,
  isRefreshing,
  onRefresh,
  isMock,
  alerts = [],
}) => {
  const [showAlertsDropdown, setShowAlertsDropdown] = useState<boolean>(false);
  const [alertList, setAlertList] = useState<MarketAlertItem[]>(alerts);

  const unreadCount = alertList.filter((a) => !a.read).length;

  const markAllRead = () => {
    setAlertList((prev) => prev.map((a) => ({ ...a, read: true })));
  };

  const connection =
    connectionStatus === 'LIVE'
      ? { label: 'Live data', dot: 'bg-emerald-400', text: 'text-emerald-300' }
      : connectionStatus === 'DEMO'
      ? { label: 'Sample data', dot: 'bg-amber-400', text: 'text-amber-300' }
      : { label: 'Disconnected', dot: 'bg-rose-400', text: 'text-rose-300' };

  return (
    <div className="rounded-2xl border border-white/10 bg-surface p-5 sm:p-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-[1.75rem]">IPO market</h1>
          <p className="mt-1 text-sm text-slate-400">
            Subscription, grey-market premium and listing prices for current Indian IPOs.
          </p>
          <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span className={`inline-flex items-center gap-1.5 ${connection.text}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${connection.dot}`} aria-hidden="true" />
              {connection.label}
            </span>
            <span className="inline-flex items-center gap-1.5 text-slate-400">
              <span
                className={`h-1.5 w-1.5 rounded-full ${marketStatus === 'OPEN' ? 'bg-emerald-400' : 'bg-slate-500'}`}
                aria-hidden="true"
              />
              NSE {marketStatus === 'OPEN' ? 'open' : marketStatus.toLowerCase()}
            </span>
            <span className="inline-flex items-center gap-1.5 text-slate-400">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              {!lastUpdated ? 'Updated just now' : /^sync/i.test(lastUpdated) ? 'Loading…' : `Updated ${lastUpdated}`}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-white/10 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            {isRefreshing ? 'Refreshing…' : 'Refresh'}
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setShowAlertsDropdown(!showAlertsDropdown)}
              aria-expanded={showAlertsDropdown}
              aria-label={unreadCount > 0 ? `Market alerts (${unreadCount} new)` : 'Market alerts'}
              className="relative rounded-lg border border-white/10 bg-white/5 p-2 text-slate-300 transition hover:bg-white/10 hover:text-white"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-cyan-500 text-[10px] font-bold text-slate-950">
                  {unreadCount}
                </span>
              )}
            </button>

            {showAlertsDropdown && (
              <div className="fixed inset-x-4 top-28 z-50 space-y-3 rounded-xl border border-white/15 bg-surface p-4 shadow-lg sm:absolute sm:inset-x-auto sm:right-0 sm:top-auto sm:mt-2 sm:w-96">
                <div className="flex items-center justify-between border-b border-white/10 pb-2">
                  <span className="text-xs font-semibold text-white">Market alerts</span>
                  <div className="flex items-center gap-2">
                    {unreadCount > 0 && (
                      <button type="button" onClick={markAllRead} className="text-[11px] text-cyan-400 hover:underline">
                        Mark all read
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowAlertsDropdown(false)}
                      aria-label="Close alerts"
                      className="rounded-md p-1 text-slate-400 hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {alertList.length === 0 ? (
                  <p className="py-4 text-center text-xs text-slate-400">No market alerts right now.</p>
                ) : (
                  <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                    {alertList.map((alert) => (
                      <div
                        key={alert.id}
                        className={`space-y-1 rounded-lg border p-3 text-xs ${
                          alert.read ? 'border-white/5 bg-slate-900/40 text-slate-400' : 'border-cyan-500/25 bg-cyan-500/5 text-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 font-semibold">
                          <span className="flex items-center gap-1.5 text-white">
                            {alert.type === 'SUBSCRIPTION' && <Flame className="h-3.5 w-3.5 text-amber-400" />}
                            {alert.type === 'GMP' && <TrendingUp className="h-3.5 w-3.5 text-emerald-400" />}
                            {alert.type === 'CLOSING_SOON' && <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />}
                            {alert.type === 'PRICE_MOVE' && <CheckCircle2 className="h-3.5 w-3.5 text-cyan-400" />}
                            {alert.title}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-slate-500">{alert.timestamp}</span>
                        </div>
                        <p className="text-[11px] leading-relaxed text-slate-300">{alert.message}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
