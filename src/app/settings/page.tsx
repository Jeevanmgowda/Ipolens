import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { Navbar } from '@/components/Navbar';
import { AppearanceSettings } from '@/components/settings/AppearanceSettings';
import { ACCENT_COOKIE, MODE_COOKIE, parseAccent, parseMode } from '@/lib/theme';

export const metadata: Metadata = {
  title: 'Settings',
  description: 'Choose light or dark mode and an accent colour for IPOLENS.',
  alternates: { canonical: '/settings' },
  robots: { index: false },
};

export default async function SettingsPage() {
  const store = await cookies();
  const mode = parseMode(store.get(MODE_COOKIE)?.value);
  const accent = parseAccent(store.get(ACCENT_COOKIE)?.value);

  return (
    <div className="flex min-h-screen flex-col">
      <Navbar />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 sm:px-6">
        <h1 className="text-2xl font-semibold text-white">Settings</h1>
        <p className="mt-1 text-sm text-slate-400">Saved in this browser. Changes apply straight away.</p>
        <AppearanceSettings initialMode={mode} initialAccent={accent} />
      </main>
    </div>
  );
}
