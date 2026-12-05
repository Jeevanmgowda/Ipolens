'use client';

import type { LiveIpoSummary } from '@/types/ipo';
import React, { useState, useEffect, useMemo } from 'react';
import { FamilyPanProfile } from '@/types/pan';
import {
  OptimizationResult,
  OptimizationStrategy,
  PanAllocationRecommendation,
} from '@/lib/services/allocation-optimizer.service';
import {
  X,
  ScanSearch,
  TrendingUp,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Users,
  Coins,
  ArrowRight,
  Info,
  Layers,
  Zap,
  RefreshCw,
} from 'lucide-react';

interface ActiveIpoOption {
  symbol: string;
  companyName: string;
  price: number;
  lotSize: number;
  gmp: number;
  totalMultiple: number;
  series: string;
}


interface SmartAllocationModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultSymbol?: string;
  onApplicationsSubmitted?: () => void;
}

export const SmartAllocationModal: React.FC<SmartAllocationModalProps> = ({
  isOpen,
  onClose,
  defaultSymbol = 'NSE',
  onApplicationsSubmitted,
}) => {
  const [selectedSymbol, setSelectedSymbol] = useState<string>(defaultSymbol);
  const [profiles, setProfiles] = useState<FamilyPanProfile[]>([]);
  const [budget, setBudget] = useState<number>(350000);
  const [strategy, setStrategy] = useState<OptimizationStrategy>('max_probability');

  const [loading, setLoading] = useState<boolean>(false);
  const [optimizing, setOptimizing] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [result, setResult] = useState<OptimizationResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Dynamic available IPOs
  // Filled from /api/ipos/live; empty until it loads (no placeholder issues).
  const [availableIpos, setAvailableIpos] = useState<ActiveIpoOption[]>([]);

  // Selected IPO details
  const activeIpo = useMemo(() => {
    return (
      availableIpos.find((i) => i.symbol === selectedSymbol) ||
      availableIpos[0] ||
      null
    );
  }, [availableIpos, selectedSymbol]);

  // Load registered PANs and live active IPOs on modal open
  useEffect(() => {
    if (!isOpen) return;

    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads server data / subscribes to the live stream when mounted; state is set by that external work
    setLoading(true);
    fetch('/api/pans')
      .then((r) => r.json())
      .then((json) => {
        if (json.success && Array.isArray(json.data)) {
          setProfiles(json.data);
        }
      })
      .catch((err) => console.error(err))
      .finally(() => setLoading(false));

    // Fetch live market IPOs to optimize on actual open or forthcoming offerings
    fetch('/api/ipos/live')
      .then((r) => r.json())
      .then((json) => {
        if (json.success && Array.isArray(json.data) && json.data.length > 0) {
          const liveActive = json.data
            .filter((i: LiveIpoSummary) => i.status === 'Active' || i.status === 'Forthcoming')
            .slice(0, 8)
            .map((item: LiveIpoSummary): ActiveIpoOption | null => {
              const match = (item.priceBand || item.issuePrice || '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)/g);
              const price = item.priceHigh || (match ? parseFloat(match[match.length - 1]) : 0);
              const lotSize = Number(String(item.lotSize ?? '').replace(/,/g, ''));
              // Without a real price band and lot size there is nothing to optimise.
              if (!(price > 0) || !(lotSize > 0)) return null;
              return {
                symbol: item.symbol,
                companyName: item.companyName,
                price,
                lotSize,
                // No quote means no premium: never assume one.
                gmp: item.gmpEstimate ?? 0,
                totalMultiple: parseFloat(item.noOfTime || '') || 0,
                series: item.series,
              };
            })
            .filter((o: ActiveIpoOption | null): o is ActiveIpoOption => o !== null);

          if (liveActive.length > 0) {
            setAvailableIpos(liveActive);
            if (!defaultSymbol || defaultSymbol === 'NSE') {
              setSelectedSymbol(liveActive[0].symbol);
            }
          }
        }
      })
      .catch(() => {});
  }, [isOpen, defaultSymbol]);

  // Trigger optimization whenever IPO, budget, strategy, or profiles change
  useEffect(() => {
    if (!isOpen || !activeIpo) return;

    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads server data / subscribes to the live stream when mounted; state is set by that external work
    setOptimizing(true);
    setError(null);

    fetch('/api/pans/optimize-allocation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: activeIpo.symbol,
        companyName: activeIpo.companyName,
        price: activeIpo.price,
        lotSize: activeIpo.lotSize,
        gmp: activeIpo.gmp,
        totalBudget: budget,
        strategy,
        pans: profiles,
      }),
    })
      .then((r) => r.json())
      .then((json) => {
        if (json.success && json.data) {
          setResult(json.data);
        } else {
          setError(json.error || 'Optimization failed');
        }
      })
      .catch((err) => {
        setError(err.message || 'Error reaching optimization engine');
      })
      .finally(() => setOptimizing(false));
  }, [isOpen, selectedSymbol, budget, strategy, profiles, activeIpo]);

  if (!isOpen) return null;

  const handleExecuteBids = async () => {
    if (!result || result.allocations.length === 0) return;

    const activeAllocations = result.allocations.filter((a) => a.category !== 'Skip');
    if (activeAllocations.length === 0) {
      setError('No active allocations to submit. Please increase budget or register PANs.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccessMessage(null);

    let submittedCount = 0;
    const errors: string[] = [];

    for (const alloc of activeAllocations) {
      try {
        const res = await fetch('/api/applications', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ipoSymbol: result.symbol,
            companyName: result.companyName,
            panId: alloc.panId,
            panNumber: alloc.panMasked,
            holderName: alloc.holderName,
            relationship: alloc.relationship,
            category: alloc.category,
            lots: alloc.lots,
            shares: alloc.shares,
            bidPrice: result.price,
            blockedAmount: alloc.blockedCapital,
          }),
        });

        const json = await res.json();
        if (json.success) {
          submittedCount++;
        } else {
          errors.push(`${alloc.holderName}: ${json.error}`);
        }
      } catch (err) {
        errors.push(`${alloc.holderName}: ${(err as Error).message}`);
      }
    }

    setSubmitting(false);

    if (errors.length > 0) {
      setError(`Submitted ${submittedCount} bids. Alerts: ${errors.join(', ')}`);
    } else {
      setSuccessMessage(
        `Successfully scheduled ${submittedCount} optimal bids across your family PANs! Track status in Application Tracker.`
      );
      if (onApplicationsSubmitted) {
        onApplicationsSubmitted();
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-md overflow-y-auto">
      <div className="relative w-full max-w-4xl bg-surface border border-white/10 rounded-2xl shadow-2xl overflow-hidden my-auto flex flex-col max-h-[92vh]">
        {/* Modal Header */}
        <div className="p-5 border-b border-white/10 bg-slate-900/60 flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-cyan-500/20 border border-cyan-500/30 text-cyan-400">
              <ScanSearch className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-semibold text-white tracking-wide">
                  Smart Multi-PAN Allocation Engine
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  Live Telemetry
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                SEBI Allotment Probability Maximizer • Combinatorial Multi-Lot Optimization
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-white rounded-lg hover:bg-white/5 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-5 sm:p-6 overflow-y-auto space-y-6 flex-1 text-slate-200 text-xs sm:text-sm">
          {/* Step 1: Active IPO Selector */}
          <div className="space-y-2.5">
            <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-cyan-400" />
              1. Select Active IPO for Optimization
            </label>
            {availableIpos.length === 0 && (
              <p className="rounded-xl border border-white/5 bg-slate-900/40 p-3 text-xs text-slate-400">
                No open or upcoming IPO with a published price band and lot size right now.
              </p>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {availableIpos.map((ipo) => {
                const isSelected = selectedSymbol === ipo.symbol;
                return (
                  <button
                    key={ipo.symbol}
                    type="button"
                    onClick={() => setSelectedSymbol(ipo.symbol)}
                    className={`p-3 rounded-xl border text-left transition cursor-pointer flex flex-col justify-between gap-1.5 ${
                      isSelected
                        ? 'bg-cyan-500/10 border-cyan-500/50 text-white'
                        : 'bg-slate-900/40 border-white/5 hover:border-white/20 text-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-xs">{ipo.symbol}</span>
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-white/5 text-slate-400">
                        {ipo.series}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">
                      ₹{ipo.price} • Lot: {ipo.lotSize}
                    </div>
                    <div className="flex items-center justify-between text-[11px] pt-1 border-t border-white/5">
                      <span className={ipo.gmp > 0 ? 'text-emerald-400 font-semibold' : 'text-slate-500'}>
                        {ipo.gmp > 0 ? `GMP +₹${ipo.gmp}` : 'No GMP quote'}
                      </span>
                      <span className="text-purple-400 font-medium">
                        {ipo.totalMultiple > 0 ? `${ipo.totalMultiple}x total` : 'Not subscribed yet'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Live Subscription Telemetry Ribbon */}
          {result?.telemetrySnapshot && (
            <div className="p-3.5 rounded-xl bg-slate-900/80 border border-white/10 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-amber-400" />
                <span className="font-semibold text-slate-200">
                  Subscription
                </span>
                {result.telemetrySnapshot.source && (
                  <span className="text-[11px] text-slate-500">{result.telemetrySnapshot.source}</span>
                )}
              </div>
              {!result.telemetrySnapshot.available ? (
                <span className="text-slate-400">No bidding data yet, so odds are not shown.</span>
              ) : (
              <div className="flex items-center gap-3 sm:gap-6">
                <div>
                  <span className="text-slate-400">Retail (RII): </span>
                  <span className="font-semibold text-cyan-400">
                    {result.telemetrySnapshot.retailMultiple}x
                  </span>
                </div>
                <div>
                  <span className="text-slate-400">Small NII (sNII): </span>
                  <span className="font-semibold text-emerald-400">
                    {result.telemetrySnapshot.sNiiMultiple}x
                  </span>
                </div>
                <div>
                  <span className="text-slate-400">Big NII (bNII): </span>
                  <span className="font-semibold text-purple-400">
                    {result.telemetrySnapshot.bNiiMultiple}x
                  </span>
                </div>
                <div>
                  <span className="text-slate-400">QIB: </span>
                  <span className="font-semibold text-slate-300">
                    {result.telemetrySnapshot.qibMultiple}x
                  </span>
                </div>
              </div>
              )}
            </div>
          )}

          {/* Step 2: Budget & Optimization Strategy */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Total Budget */}
            <div className="p-4 rounded-xl bg-slate-900/40 border border-white/5 space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                  <Coins className="w-3.5 h-3.5 text-amber-400" />
                  2. Total Available Capital Budget
                </label>
                <span className="text-sm font-semibold text-white">
                  ₹{budget.toLocaleString('en-IN')}
                </span>
              </div>

              <input
                type="range"
                min={25000}
                max={1500000}
                step={25000}
                value={budget}
                onChange={(e) => setBudget(Number(e.target.value))}
                className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-cyan-400"
              />

              <div className="flex flex-wrap gap-1.5">
                {[50000, 150000, 350000, 500000, 1000000].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setBudget(preset)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                      budget === preset
                        ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-300'
                        : 'bg-white/5 border-white/5 text-slate-400 hover:text-white'
                    }`}
                  >
                    ₹{(preset / 100000).toFixed(1)}L
                  </button>
                ))}
              </div>
            </div>

            {/* Optimization Strategy */}
            <div className="p-4 rounded-xl bg-slate-900/40 border border-white/5 space-y-3">
              <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5 text-purple-400" />
                3. Mathematical Objective
              </label>

              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => setStrategy('max_probability')}
                  className={`p-2 rounded-xl border text-center transition cursor-pointer ${
                    strategy === 'max_probability'
                      ? 'bg-purple-500/20 border-purple-500/50 text-white font-semibold'
                      : 'bg-white/5 border-white/5 text-slate-400 hover:text-white'
                  }`}
                >
                  <div className="text-xs">Max odds</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">At least 1 win</div>
                </button>

                <button
                  type="button"
                  onClick={() => setStrategy('max_expected_profit')}
                  className={`p-2 rounded-xl border text-center transition cursor-pointer ${
                    strategy === 'max_expected_profit'
                      ? 'bg-emerald-500/20 border-emerald-500/50 text-white font-semibold'
                      : 'bg-white/5 border-white/5 text-slate-400 hover:text-white'
                  }`}
                >
                  <div className="text-xs">Max profit</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Highest ₹ Return</div>
                </button>

                <button
                  type="button"
                  onClick={() => setStrategy('capital_efficient')}
                  className={`p-2 rounded-xl border text-center transition cursor-pointer ${
                    strategy === 'capital_efficient'
                      ? 'bg-cyan-500/20 border-cyan-500/50 text-white font-semibold'
                      : 'bg-white/5 border-white/5 text-slate-400 hover:text-white'
                  }`}
                >
                  <div className="text-xs">1 lot retail</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Min Blocked Cash</div>
                </button>
              </div>

              <p className="text-[11px] text-slate-400 leading-relaxed">
                {strategy === 'max_probability' &&
                  'Maximizes probability of winning at least one allotment.'}
                {strategy === 'max_expected_profit' &&
                  'Prioritizes sNII/bNII for multi-lot listing gains.'}
                {strategy === 'capital_efficient' &&
                  '1 lot Retail per PAN to avoid idle blocked cash.'}
              </p>
            </div>
          </div>

          {/* Step 3: Probability Uplift Comparison Hero Card */}
          {result && (
            <div className="p-5 rounded-2xl bg-surface border border-cyan-500/30 shadow-xl space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <span className="text-[11px] font-semibold text-cyan-400">
                    Mathematical Advantage Analysis
                  </span>
                  <h4 className="text-base font-semibold text-white flex items-center gap-2">
                    Combined Allotment Probability: {(result.smartStrategy.allotmentProbability * 100).toFixed(1)}%
                  </h4>
                </div>

                <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 font-semibold text-xs">
                  <TrendingUp className="w-4 h-4" />
                  <span>+{result.smartStrategy.probabilityUpliftPercent}% Probability Boost</span>
                </div>
              </div>

              {/* Progress Odds Comparison Visual */}
              <div className="space-y-3 pt-2">
                {/* Naive Baseline */}
                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-slate-400">Single-PAN Retail Lottery (Standard):</span>
                    <span className="font-semibold text-slate-300">
                      {(result.naiveStrategy.allotmentProbability * 100).toFixed(1)}%
                    </span>
                  </div>
                  <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-slate-500 rounded-full transition-colors duration-500"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(3, result.naiveStrategy.allotmentProbability * 100)
                        )}%`,
                      }}
                    />
                  </div>
                </div>

                {/* Smart Multi-PAN Diversified */}
                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-cyan-300 font-semibold">
                      IPOLENS Smart Multi-PAN Allocation:
                    </span>
                    <span className="font-semibold text-cyan-400">
                      {(result.smartStrategy.allotmentProbability * 100).toFixed(1)}%
                    </span>
                  </div>
                  <div className="w-full h-3 bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-cyan-400 rounded-full transition-colors duration-700"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(5, result.smartStrategy.allotmentProbability * 100)
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Financial Metrics Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 text-xs border-t border-white/10">
                <div className="p-2.5 rounded-xl bg-white/5">
                  <div className="text-slate-400 text-[11px]">Capital Blocked</div>
                  <div className="text-white font-semibold mt-0.5">
                    ₹{result.totalCapitalBlocked.toLocaleString('en-IN')}
                  </div>
                </div>
                <div className="p-2.5 rounded-xl bg-white/5">
                  <div className="text-slate-400 text-[11px]">Unutilized Cash</div>
                  <div className="text-slate-300 font-semibold mt-0.5">
                    ₹{result.unutilizedCapital.toLocaleString('en-IN')}
                  </div>
                </div>
                <div className="p-2.5 rounded-xl bg-white/5">
                  <div className="text-slate-400 text-[11px]">Expected Allotted Lots</div>
                  <div className="text-purple-300 font-semibold mt-0.5">
                    {result.smartStrategy.expectedLots} Lots
                  </div>
                </div>
                <div className="p-2.5 rounded-xl bg-white/5">
                  <div className="text-slate-400 text-[11px]">Expected Listing Gain</div>
                  <div className="text-emerald-400 font-semibold mt-0.5">
                    +₹{result.smartStrategy.expectedGains.toLocaleString('en-IN')}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Strategic Rationale Explanation */}
          {result?.recommendationRationale && result.recommendationRationale.length > 0 && (
            <div className="p-4 rounded-xl bg-slate-900/40 border border-white/5 space-y-2 text-xs text-slate-300">
              <div className="flex items-center gap-1.5 font-semibold text-cyan-300">
                <Info className="w-4 h-4" />
                <span>Optimization Logic & SEBI Rules Applied:</span>
              </div>
              <ul className="list-disc list-inside space-y-1.5 text-slate-400 pl-1 leading-relaxed">
                {result.recommendationRationale.map((rationale, idx) => (
                  <li key={idx}>
                    <span className="text-slate-300">{rationale}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Step 4: Per-PAN Allocation Breakdown */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-cyan-400" />
                4. Recommended Family PAN Distribution ({result?.allocations.length || 0} PANs)
              </label>
              {profiles.length === 0 && (
                <span className="text-[11px] text-amber-400">
                  Tip: Add family PANs in Family PAN Manager to apply!
                </span>
              )}
            </div>

            {profiles.length === 0 ? (
              <div className="p-6 text-center rounded-xl bg-slate-900/40 border border-dashed border-white/10 space-y-2">
                <Users className="w-8 h-8 text-slate-500 mx-auto" />
                <p className="text-slate-300 font-medium">No Family PANs Registered</p>
                <p className="text-slate-500 text-xs">
                  Register your family accounts (Self, Spouse, Parents, Children) in the Family PAN Manager to automatically optimize and submit coordinated bids.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-white/10">
                <table className="w-full text-left text-xs text-slate-300">
                  <thead className="bg-slate-900/80 text-slate-400 text-[11px] border-b border-white/10">
                    <tr>
                      <th className="p-3">Family Member</th>
                      <th className="p-3">Category</th>
                      <th className="p-3">Lots</th>
                      <th className="p-3">Blocked Outlay</th>
                      <th className="p-3">Lottery Odds</th>
                      <th className="p-3">Rationale</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 bg-slate-950/40">
                    {result?.allocations.map((alloc) => {
                      const isSkip = alloc.category === 'Skip';
                      return (
                        <tr
                          key={alloc.panId}
                          className={isSkip ? 'opacity-40 bg-white/[0.01]' : 'hover:bg-white/[0.02]'}
                        >
                          <td className="p-3">
                            <div className="font-semibold text-white">
                              {alloc.holderName}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {alloc.relationship} • {alloc.panMasked} ({alloc.broker})
                            </div>
                          </td>
                          <td className="p-3">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                                alloc.category === 'sNII'
                                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                                  : alloc.category === 'bNII'
                                  ? 'bg-purple-500/10 text-purple-400 border-purple-500/30'
                                  : alloc.category === 'Retail'
                                  ? 'bg-cyan-500/10 text-cyan-400 border-cyan-500/30'
                                  : 'bg-slate-800 text-slate-400 border-slate-700'
                              }`}
                            >
                              {alloc.category}
                            </span>
                          </td>
                          <td className="p-3 font-semibold text-white">
                            {alloc.lots > 0 ? `${alloc.lots} Lots` : '—'}
                          </td>
                          <td className="p-3 font-semibold text-slate-200">
                            {alloc.blockedCapital > 0
                              ? `₹${alloc.blockedCapital.toLocaleString('en-IN')}`
                              : '—'}
                          </td>
                          <td className="p-3">
                            <span className="text-cyan-300 font-medium">
                              {alloc.oddsRatioText}
                            </span>
                          </td>
                          <td className="p-3 text-[11px] text-slate-400 max-w-xs">
                            {alloc.reason}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Feedback / Alert Banners */}
          {error && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 flex items-center gap-2.5 text-xs">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {successMessage && (
            <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 flex items-center gap-2.5 text-xs">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
              <span>{successMessage}</span>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="p-4 border-t border-white/10 bg-slate-900/80 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>SEBI ICDR compliant. Automatically audits and prevents duplicate bids per PAN.</span>
          </div>

          <div className="flex items-center gap-2.5 w-full sm:w-auto">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 sm:flex-none px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-semibold border border-white/10 transition cursor-pointer"
            >
              Close
            </button>

            {profiles.length > 0 && (
              <button
                type="button"
                onClick={handleExecuteBids}
                disabled={submitting || optimizing}
                className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-black text-xs font-semibold transition cursor-pointer disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Submitting Family Bids...</span>
                  </>
                ) : (
                  <>
                    <Zap className="w-4 h-4" />
                    <span>Execute Optimal Family Bids</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
