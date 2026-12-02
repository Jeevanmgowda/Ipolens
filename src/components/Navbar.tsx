'use client';

import React, { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import {
  Activity,
  Sparkles,
  Users,
  CheckCircle,
  PieChart,
  RefreshCw,
  LogIn,
  LogOut,
  ChevronDown,
  Bell,
  Star,
  Lock,
  Menu,
  X,
  Trash2,
  Settings,
} from 'lucide-react';
import { NotificationDrawer } from '@/components/notifications/NotificationDrawer';
import { MarketIndexTicker } from '@/components/MarketIndexTicker';
import { useToast } from '@/components/ui/Toast';

export type ActiveTab = 'radar' | 'analyst' | 'pans' | 'allotment' | 'portfolio' | 'watchlist' | 'lockin';

interface NavbarProps {
  activeTab?: ActiveTab;
  setActiveTab?: (tab: ActiveTab) => void;
  activeIpoCount?: number;
  isRefreshing?: boolean;
  onRefresh?: () => void;
  lastUpdatedTime?: string;
}

const TABS: Array<{ id: ActiveTab; label: string; Icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'radar', label: 'Live IPO Radar', Icon: Activity },
  { id: 'analyst', label: 'AI DRHP Analyst', Icon: Sparkles },
  { id: 'pans', label: 'Family PANs', Icon: Users },
  { id: 'allotment', label: 'Allotment Check', Icon: CheckCircle },
  { id: 'portfolio', label: 'Demat Portfolio', Icon: PieChart },
  { id: 'watchlist', label: 'Watchlist', Icon: Star },
  { id: 'lockin', label: 'Anchor Lock-In', Icon: Lock },
];

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  setActiveTab,
  activeIpoCount = 0,
  isRefreshing = false,
  onRefresh,
}) => {
  const pathname = usePathname();
  const router = useRouter();
  const toast = useToast();
  const { user, isAuthenticated, signOut } = useAuth();
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [unreadNotifCount, setUnreadNotifCount] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const handleTabClick = (tab: ActiveTab) => {
    setIsMobileMenuOpen(false);
    if (pathname !== '/' || !setActiveTab) {
      router.push(tab === 'radar' ? '/' : `/?tab=${tab}`);
    } else {
      setActiveTab(tab);
    }
  };

  const handleLogoClick = (e: React.MouseEvent) => {
    // On the home page the logo resets to the radar tab instead of reloading.
    if (pathname === '/' && setActiveTab) {
      e.preventDefault();
      setActiveTab('radar');
      setIsMobileMenuOpen(false);
    }
  };

  const handleSignOut = () => {
    setIsDropdownOpen(false);
    signOut();
    toast.info('You have been signed out.');
  };

  const handleDeleteMyData = async () => {
    if (
      !confirm(
        'Delete all your stored data (family PAN profiles, applications, portfolio holdings, watchlist and notifications)? This cannot be undone.'
      )
    ) {
      return;
    }
    setDeleting(true);
    try {
      const res = await fetch('/api/user/data', { method: 'DELETE' });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success) {
        toast.success('Your stored data has been deleted.');
        setIsDropdownOpen(false);
        router.refresh();
      } else {
        toast.error(json.error || 'Could not delete your data. Please try again.');
      }
    } catch {
      toast.error('Could not reach the server. Please try again.');
    } finally {
      setDeleting(false);
    }
  };

  // Close the account dropdown on outside click, and both menus on Escape.
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsDropdownOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsDropdownOpen(false);
        setIsMobileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, []);

  // Close the mobile menu after navigation (state reset during render when the route changes).
  const [menuPathname, setMenuPathname] = useState(pathname);
  if (menuPathname !== pathname) {
    setMenuPathname(pathname);
    setIsMobileMenuOpen(false);
  }

  const tabButtonClass = (id: ActiveTab) =>
    activeTab === id ? 'bg-cyan-500 text-black' : 'text-slate-400 hover:text-slate-100 hover:bg-white/5';

  return (
    <header className="sticky top-0 z-50 border-b border-white/10 bg-surface">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Top bar: market indices and account */}
        <div className="flex items-center justify-between gap-3 h-14 border-b border-white/5 py-2 text-xs">
          <MarketIndexTicker />

          <div className="flex items-center gap-2 shrink-0">
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={isRefreshing}
                title="Refresh IPO data"
                aria-label="Refresh IPO data"
                className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white transition cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin text-cyan-400' : ''}`} />
                <span className="hidden md:inline">{isRefreshing ? 'Refreshing…' : 'Refresh'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsNotifOpen(true)}
              title="Notifications"
              aria-label={unreadNotifCount > 0 ? `Notifications (${unreadNotifCount} unread)` : 'Notifications'}
              className="relative p-1.5 rounded-md bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white transition cursor-pointer"
            >
              <Bell className="w-3.5 h-3.5" />
              {unreadNotifCount > 0 && (
                <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-cyan-400 text-black text-[9px] font-bold flex items-center justify-center">
                  {unreadNotifCount > 9 ? '9+' : unreadNotifCount}
                </span>
              )}
            </button>

            <div className="h-3.5 w-px bg-white/10 hidden sm:block" />

            {isAuthenticated && user ? (
              <div className="relative" ref={dropdownRef}>
                <button
                  type="button"
                  onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                  aria-haspopup="menu"
                  aria-expanded={isDropdownOpen}
                  aria-label="Account menu"
                  className="flex items-center gap-2 px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 transition cursor-pointer"
                >
                  <div className="w-5 h-5 rounded-full bg-cyan-500 flex items-center justify-center text-[10px] font-bold text-black">
                    {user.name.charAt(0).toUpperCase()}
                  </div>
                  <span className="text-xs font-medium max-w-[100px] truncate hidden md:inline">{user.name}</span>
                  <ChevronDown
                    className={`w-3 h-3 text-slate-400 transition-transform duration-200 ${isDropdownOpen ? 'rotate-180' : ''}`}
                  />
                </button>

                {isDropdownOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-white/15 bg-surface shadow-lg p-2 z-50"
                  >
                    <div className="p-2.5 border-b border-white/10">
                      <p className="text-xs font-semibold text-white truncate">{user.name}</p>
                      <p className="text-[11px] text-slate-400 font-mono truncate">{user.email}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <span className="text-[11px] text-slate-400">{user.investorCategory} investor</span>
                        {user.primaryPan && <span className="text-[10px] text-slate-400 font-mono">PAN: {user.primaryPan}</span>}
                      </div>
                    </div>

                    <Link
                      href="/settings"
                      role="menuitem"
                      onClick={() => setIsDropdownOpen(false)}
                      className="mt-1 w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-white/5 transition"
                    >
                      <Settings className="w-3.5 h-3.5" />
                      <span>Settings</span>
                    </Link>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleDeleteMyData}
                      disabled={deleting}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:text-white hover:bg-white/5 transition cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{deleting ? 'Deleting…' : 'Delete my stored data'}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleSignOut}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-rose-400 hover:bg-rose-500/10 transition cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Sign out</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Link
                  href="/settings"
                  title="Settings"
                  aria-label="Settings"
                  className="p-1.5 rounded-md bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white transition"
                >
                  <Settings className="w-3.5 h-3.5" />
                </Link>
                <Link
                  href="/signin"
                  className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 text-xs font-semibold transition"
                >
                  <LogIn className="w-3 h-3" />
                  <span>Sign in</span>
                </Link>
                <Link
                  href="/signup"
                  className="hidden sm:inline-flex items-center px-2.5 py-1 rounded-md bg-white/10 hover:bg-white/15 text-slate-200 text-xs font-semibold border border-white/10 transition"
                >
                  Register
                </Link>
              </div>
            )}
          </div>
        </div>

        {/* Main navigation */}
        <div className="flex items-center justify-between gap-3 py-3">
          <Link href="/" onClick={handleLogoClick} className="flex items-center gap-3 shrink-0" aria-label="IPOLENS home">
            <Image
              src="/logo.png"
              alt="IPOLENS"
              width={128}
              height={36}
              loading="eager"
              style={{ width: 'auto', height: '2.25rem' }}
              className="brand-logo object-contain"
            />
            <span className="hidden 2xl:block text-[11px] text-slate-400 font-medium leading-tight max-w-[180px]">
              IPO research and tracking
            </span>
          </Link>

          {/* Desktop tabs */}
          <nav
            aria-label="Main"
            className="hidden lg:flex items-center gap-1 p-1 rounded-xl bg-slate-900/80 border border-white/10 overflow-x-auto no-scrollbar min-w-0"
          >
            {TABS.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => handleTabClick(id)}
                aria-current={activeTab === id ? 'page' : undefined}
                className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${tabButtonClass(id)}`}
              >
                {/* Icons only from xl: at 1024–1279 px the seven labels need the room. */}
                <Icon className="hidden xl:block w-4 h-4" />
                <span>{label}</span>
                {id === 'radar' && activeIpoCount > 0 && (
                  <span
                    className={`ml-0.5 px-1.5 rounded-full text-[10px] font-bold ${
                      activeTab === 'radar' ? 'bg-black/20 text-black' : 'bg-cyan-500/20 text-cyan-300'
                    }`}
                  >
                    {activeIpoCount}
                  </span>
                )}
              </button>
            ))}
          </nav>

          {/* Mobile menu toggle */}
          <button
            type="button"
            onClick={() => setIsMobileMenuOpen((open) => !open)}
            aria-expanded={isMobileMenuOpen}
            aria-controls="mobile-nav"
            aria-label={isMobileMenuOpen ? 'Close menu' : 'Open menu'}
            className="lg:hidden flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-900/80 border border-white/10 text-slate-200 text-xs font-semibold"
          >
            {isMobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            <span>{TABS.find((t) => t.id === activeTab)?.label ?? 'Menu'}</span>
          </button>
        </div>

        {/* Mobile menu panel */}
        {isMobileMenuOpen && (
          <nav id="mobile-nav" aria-label="Main" className="lg:hidden pb-3">
            <ul className="grid grid-cols-1 gap-1 rounded-xl bg-slate-900/95 border border-white/10 p-2">
              {TABS.map(({ id, label, Icon }) => (
                <li key={id}>
                  <button
                    type="button"
                    onClick={() => handleTabClick(id)}
                    aria-current={activeTab === id ? 'page' : undefined}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-semibold transition ${tabButtonClass(id)}`}
                  >
                    <Icon className="w-4 h-4" />
                    <span className="flex-1 text-left">{label}</span>
                    {id === 'radar' && activeIpoCount > 0 && (
                      <span className="px-1.5 rounded-full text-[10px] font-bold bg-cyan-500/20 text-cyan-300">{activeIpoCount}</span>
                    )}
                  </button>
                </li>
              ))}
              <li className="border-t border-white/10 mt-1 pt-2">
                <Link
                  href="/settings"
                  className="flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-semibold text-slate-300 hover:text-slate-100 hover:bg-white/5"
                >
                  <Settings className="w-4 h-4" />
                  Settings
                </Link>
              </li>
              {!isAuthenticated && (
                <li className="sm:hidden">
                  <Link href="/signup" className="block px-3 py-2.5 rounded-lg text-sm font-semibold text-slate-200 hover:bg-white/5">
                    Create an account
                  </Link>
                </li>
              )}
            </ul>
          </nav>
        )}
      </div>

      <NotificationDrawer isOpen={isNotifOpen} onClose={() => setIsNotifOpen(false)} onCountChange={setUnreadNotifCount} />
    </header>
  );
};
