import type { Metadata } from 'next';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { Navbar } from '@/components/Navbar';
import { AppearanceSettings } from '@/components/settings/AppearanceSettings';
import { AccountSettings } from '@/components/settings/AccountSettings';
import { AppLockSettings } from '@/components/settings/AppLockSettings';
import { TwoFactorSettings } from '@/components/settings/TwoFactorSettings';
import { NotificationSettings } from '@/components/settings/NotificationSettings';
import { PreferenceSettings } from '@/components/settings/PreferenceSettings';
import { DataSettings } from '@/components/settings/DataSettings';
import { SettingsCard, SettingsRow } from '@/components/settings/SettingsCard';
import { ACCENT_COOKIE, MODE_COOKIE, parseAccent, parseMode } from '@/lib/theme';
import { AUTO_REFRESH_COOKIE, MOTION_COOKIE } from '@/lib/client/preferences';
import pkg from '../../../package.json';

export const metadata: Metadata = {
  title: 'Settings',
  description: 'Account, appearance, alerts and data settings for IPOLENS.',
  alternates: { canonical: '/settings' },
  robots: { index: false },
};

const SECTIONS = [
  ['account', 'Account'],
  ['two-factor', 'Two-factor'],
  ['security', 'App lock'],
  ['appearance', 'Appearance'],
  ['notifications', 'Notifications'],
  ['market-data', 'Market data'],
  ['privacy', 'Privacy & data'],
  ['about', 'About'],
] as const;

export default async function SettingsPage() {
  const store = await cookies();
  const mode = parseMode(store.get(MODE_COOKIE)?.value);
  const accent = parseAccent(store.get(ACCENT_COOKIE)?.value);
  const autoRefresh = store.get(AUTO_REFRESH_COOKIE)?.value !== 'off';
  const reduceMotion = store.get(MOTION_COOKIE)?.value === 'reduce';

  return (
    <div className="flex min-h-screen flex-col">
      <Navbar />
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">
        <h1 className="text-2xl font-semibold text-white">Settings</h1>
        <div className="mt-6 grid gap-6 lg:grid-cols-[180px_1fr]">
          <nav aria-label="Settings sections" className="min-w-0 lg:sticky lg:top-24 lg:self-start">
            <ul className="flex gap-1 overflow-x-auto text-sm lg:flex-col">
              {SECTIONS.map(([id, label]) => (
                <li key={id}>
                  <a href={`#${id}`} className="block whitespace-nowrap rounded-lg px-3 py-1.5 text-slate-400 hover:bg-white/5 hover:text-white">
                    {label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>

          <div className="min-w-0 space-y-6">
            <AccountSettings />
            <TwoFactorSettings />
            <AppLockSettings />
            <AppearanceSettings initialMode={mode} initialAccent={accent} />
            <NotificationSettings />
            <PreferenceSettings initialAutoRefresh={autoRefresh} initialReduceMotion={reduceMotion} />
            <DataSettings />
            <SettingsCard id="about" title="About">
              <SettingsRow label="Version">
                <span className="font-mono text-sm text-slate-300">{pkg.version}</span>
              </SettingsRow>
              <SettingsRow label="Data sources" hint="NSE, BSE and SEBI filings; GMP from InvestorGain (unofficial); quotes via Upstox and Yahoo Finance." />
              <SettingsRow label="Legal">
                <Link href="/terms" className="text-sm text-cyan-400 hover:text-cyan-300">Terms</Link>
                <Link href="/privacy" className="text-sm text-cyan-400 hover:text-cyan-300">Privacy</Link>
                <Link href="/disclaimer" className="text-sm text-cyan-400 hover:text-cyan-300">Disclaimer</Link>
                <Link href="/contact" className="text-sm text-cyan-400 hover:text-cyan-300">Contact</Link>
              </SettingsRow>
            </SettingsCard>
          </div>
        </div>
      </main>
    </div>
  );
}
