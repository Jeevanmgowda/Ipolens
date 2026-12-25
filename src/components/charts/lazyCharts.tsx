'use client';

import dynamic from 'next/dynamic';

/**
 * Charts and chart dialogs, loaded when first opened. They bring in recharts and
 * lightweight-charts (over 200 KB compressed), which the IPO lists themselves do not need.
 */

function ChartLoading() {
  return (
    <div role="status" className="h-72 animate-pulse rounded-xl border border-white/5 bg-slate-900/40">
      <span className="sr-only">Loading chart…</span>
    </div>
  );
}

function DialogLoading() {
  return (
    <div role="status" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-cyan-400 border-t-transparent" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}

export const LiveGmpTrendChart = dynamic(
  () => import('@/components/live-market/LiveGmpTrendChart').then((m) => m.LiveGmpTrendChart),
  { loading: ChartLoading }
);
export const LiveStockPriceChart = dynamic(
  () => import('@/components/live-market/LiveStockPriceChart').then((m) => m.LiveStockPriceChart),
  { loading: ChartLoading }
);
export const PreListingChart = dynamic(
  () => import('@/components/live-market/PreListingChart').then((m) => m.PreListingChart),
  { loading: ChartLoading }
);
export const NseLiveChart = dynamic(() => import('@/components/nse-live-chart').then((m) => m.NseLiveChart), {
  loading: ChartLoading,
});
export const IpoDetailModal = dynamic(() => import('@/components/radar/IpoDetailModal').then((m) => m.IpoDetailModal), {
  loading: DialogLoading,
});
export const LiveIpoChartModal = dynamic(
  () => import('@/components/radar/LiveIpoChartModal').then((m) => m.LiveIpoChartModal),
  { loading: DialogLoading }
);
