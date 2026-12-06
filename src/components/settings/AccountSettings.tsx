'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/ui/Toast';
import { SettingsCard, SettingsRow, buttonClass } from './SettingsCard';
import { PhoneOtpForm } from '@/components/auth/PhoneOtpForm';
import { accountContactLabel, formatPhone, isPhoneAccountEmail } from '@/lib/security/phone';

const fmtDate = (iso?: string) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
};

export function AccountSettings() {
  const { user, isLoading, signOut } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [addingPhone, setAddingPhone] = useState(false);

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
          <SettingsRow label={user.name} hint={accountContactLabel(user)} />
          {user.phone ? (
            <SettingsRow
              label="Mobile number"
              hint={isPhoneAccountEmail(user.email) ? 'You sign in with an SMS code.' : 'You can also sign in with an SMS code.'}
            >
              <span className="font-mono text-sm text-slate-300">{formatPhone(user.phone)}</span>
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">Verified</span>
            </SettingsRow>
          ) : (
            <div className="px-5 py-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-sm text-slate-200">Mobile number</p>
                  <p className="mt-0.5 text-xs text-slate-400">Add a verified number to sign in with a one-time SMS code.</p>
                </div>
                {!addingPhone && (
                  <button type="button" className={buttonClass} onClick={() => setAddingPhone(true)}>
                    Add mobile number
                  </button>
                )}
              </div>
              {addingPhone && (
                <div className="mt-4 max-w-sm">
                  <PhoneOtpForm
                    purpose="link"
                    compact
                    onSuccess={() => {
                      setAddingPhone(false);
                      toast.success('Mobile number verified.');
                    }}
                  />
                  <button type="button" onClick={() => setAddingPhone(false)} className="mt-2 text-xs text-slate-400 hover:text-slate-200">
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}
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
