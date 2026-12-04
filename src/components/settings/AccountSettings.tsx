'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/ui/Toast';
import { SettingsCard, SettingsRow, buttonClass } from './SettingsCard';

const fmtDate = (iso?: string) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
};

export function AccountSettings() {
  const { user, isLoading, signOut } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const signOutEverywhere = async () => {
    if (!confirm('Sign out of IPOLENS on every device, including this one?')) return;
    setBusy(true);
    try {
      const res = await fetch('/api/auth/signout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ all: true }),
      });
      if (!res.ok) throw new Error();
      signOut();
      toast.success('Signed out on all devices.');
      router.push('/signin');
    } catch {
      toast.error('Could not sign out other devices. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsCard id="account" title="Account">
      {isLoading ? (
        <div className="px-5 py-4 text-sm text-slate-400">Loading…</div>
      ) : !user ? (
        <SettingsRow label="Not signed in" hint="Sign in to manage alerts, data and devices.">
          <Link href="/signin" className={buttonClass}>
            Sign in
          </Link>
        </SettingsRow>
      ) : (
        <>
          <SettingsRow label={user.name} hint={user.email} />
          <SettingsRow label="Investor category">
            <span className="text-sm text-slate-300">{user.investorCategory}</span>
          </SettingsRow>
          <SettingsRow label="Member since">
            <span className="text-sm text-slate-300">{fmtDate(user.createdAt)}</span>
          </SettingsRow>
          <SettingsRow label="Sessions" hint="Sign out here, or on every device.">
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                signOut();
                router.push('/');
              }}
            >
              Sign out
            </button>
            <button type="button" className={buttonClass} disabled={busy} onClick={signOutEverywhere}>
              Sign out everywhere
            </button>
          </SettingsRow>
        </>
      )}
    </SettingsCard>
  );
}
