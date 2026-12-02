'use client';

import React, { useState } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { Navbar, ActiveTab } from '@/components/Navbar';
import { LiveIpoRadar } from '@/components/radar/LiveIpoRadar';

const AiResearchView = dynamic(() =>
  import('@/components/research/AiResearchView').then((m) => m.AiResearchView)
);
const PanManager = dynamic(() => import('@/components/pans/PanManager').then((m) => m.PanManager));
const ApplicationTracker = dynamic(() =>
  import('@/components/pans/ApplicationTracker').then((m) => m.ApplicationTracker)
);
const MultiPanBiddingModal = dynamic(() =>
  import('@/components/pans/MultiPanBiddingModal').then((m) => m.MultiPanBiddingModal)
);
const AllotmentChecker = dynamic(() =>
  import('@/components/allotment/AllotmentChecker').then((m) => m.AllotmentChecker)
);
const PortfolioDashboard = dynamic(() =>
  import('@/components/portfolio/PortfolioDashboard').then((m) => m.PortfolioDashboard)
);
const WatchlistView = dynamic(() =>
  import('@/components/watchlist/WatchlistView').then((m) => m.WatchlistView)
);
const AnchorLockInTracker = dynamic(() =>
  import('@/components/radar/AnchorLockInTracker').then((m) => m.AnchorLockInTracker)
);

const TAB_IDS: readonly ActiveTab[] = ['radar', 'analyst', 'pans', 'allotment', 'portfolio', 'watchlist', 'lockin'];

function isTab(value: string | null): value is ActiveTab {
  return value !== null && (TAB_IDS as readonly string[]).includes(value);
}

export default function Home() {
  // Initial tab and analyst symbol come from the URL (e.g. /?tab=analyst&symbol=SWIGGY from /live-market).
  // Pages render per request, so the real search params are available on the server too.
  const searchParams = useSearchParams();
  const tabParam = searchParams.get('tab');
  const symbolParam = searchParams.get('symbol');
  const [activeTab, setActiveTab] = useState<ActiveTab>(isTab(tabParam) ? tabParam : 'radar');
  const [activeIpoCount, setActiveIpoCount] = useState<number>(0);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [refreshKey, setRefreshKey] = useState<number>(0);

  // Multi-PAN Bidding Modal State
  const [isMultiApplyOpen, setIsMultiApplyOpen] = useState<boolean>(false);
  const [selectedIpoForApply, setSelectedIpoForApply] = useState<{
    symbol: string;
    companyName: string;
    price: number;
    lotSize: number;
  }>({
    // Filled in when the user picks an IPO; no placeholder issue is preselected.
    symbol: '',
    companyName: '',
    price: 0,
    lotSize: 0,
  });

  // AI Analyst selection state
  const [selectedIpoForAi, setSelectedIpoForAi] = useState<{
    symbol: string;
    companyName: string;
  }>(symbolParam ? { symbol: symbolParam, companyName: symbolParam } : { symbol: '', companyName: '' });

  const handleApplyWithPans = (
    symbol: string,
    companyName: string,
    price: number,
    lotSize: number
  ) => {
    setSelectedIpoForApply({ symbol, companyName, price, lotSize });
    setIsMultiApplyOpen(true);
  };

  const handleAnalyzeAi = (symbol: string, companyName: string) => {
    setSelectedIpoForAi({ symbol, companyName });
    setActiveTab('analyst');
  };

  const handleGlobalRefresh = () => {
    setIsRefreshing(true);
    setRefreshKey((prev) => prev + 1);
    setTimeout(() => setIsRefreshing(false), 800);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#060913] text-slate-100">
      {/* Global Navigation Header */}
      <Navbar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        activeIpoCount={activeIpoCount}
        isRefreshing={isRefreshing}
        onRefresh={handleGlobalRefresh}
      />

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        {/* Module 1: Live IPO Radar */}
        {activeTab === 'radar' && (
          <div className="space-y-6">
            <LiveIpoRadar
              key={refreshKey}
              onApplyWithPans={handleApplyWithPans}
              onAnalyzeAi={handleAnalyzeAi}
              onIposLoaded={(count) => setActiveIpoCount(count)}
            />
          </div>
        )}

        {/* Module 2: AI DRHP Analyst */}
        {activeTab === 'analyst' && (
          <div className="space-y-6">
            <AiResearchView
              initialSymbol={selectedIpoForAi.symbol}
              initialCompanyName={selectedIpoForAi.companyName}
              onBackToRadar={() => setActiveTab('radar')}
            />
          </div>
        )}

        {/* Module 3: Family Multi-PAN Manager & Applications */}
        {activeTab === 'pans' && (
          <div className="space-y-8">
            <PanManager onOpenMultiApply={() => setIsMultiApplyOpen(true)} />
            <ApplicationTracker onRefreshTrigger={refreshKey} />
          </div>
        )}

        {/* Module 4: 1-Click Allotment Checker & Scanner */}
        {activeTab === 'allotment' && (
          <div className="space-y-6">
            <AllotmentChecker />
          </div>
        )}

        {/* Module 5: Demat Portfolio & P&L Tracker */}
        {activeTab === 'portfolio' && (
          <div className="space-y-6">
            <PortfolioDashboard />
          </div>
        )}

        {/* Module 6: Watchlist & Custom Alerts */}
        {activeTab === 'watchlist' && (
          <div className="space-y-6">
            <WatchlistView />
          </div>
        )}

        {/* Module 7: Anchor Investor Lock-In Expiry Tracker */}
        {activeTab === 'lockin' && (
          <div className="space-y-6">
            <AnchorLockInTracker />
          </div>
        )}
      </main>

      {/* Multi-PAN Bidding Modal */}
      <MultiPanBiddingModal
        isOpen={isMultiApplyOpen}
        onClose={() => setIsMultiApplyOpen(false)}
        defaultSymbol={selectedIpoForApply.symbol}
        defaultCompanyName={selectedIpoForApply.companyName}
        defaultPrice={selectedIpoForApply.price}
        defaultLotSize={selectedIpoForApply.lotSize}
        onSuccess={() => {
          setRefreshKey((prev) => prev + 1);
        }}
      />

    </div>
  );
}
