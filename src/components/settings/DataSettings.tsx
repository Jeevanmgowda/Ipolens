'use client';

import { useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/ui/Toast';
import { SettingsCard, SettingsRow, buttonClass, dangerButtonClass } from './SettingsCard';

export function DataSettings() {
  const { isAuthenticated } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const deleteData = async () => {
    if (
      !confirm(
        'Delete your family PAN profiles, applications, portfolio, watchlist and notifications? This cannot be undone.'
      )
    )
      return;
    setBusy(true);
    try {
      const res = await fetch('/api/user/data', { method: 'DELETE' });
      if (!res.ok) throw new Error();
      toast.success('Your stored data has been deleted.');
    } catch {
      toast.error('Could not delete your data. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsCard id="privacy" title="Privacy & data">
      {isAuthenticated ? (
        <>
          <SettingsRow label="Download your data" hint="JSON file. PANs are masked.">
            <a href="/api/user/data" download className={buttonClass}>
              Download
            </a>
          </SettingsRow>
          <SettingsRow label="Delete your data" hint="Keeps your account; removes everything stored in it.">
            <button type="button" className={dangerButtonClass} disabled={busy} onClick={deleteData}>
              Delete data
            </button>
          </SettingsRow>
        </>
      ) : (
        <SettingsRow label="Sign in to download or delete your data." />
      )}
    </SettingsCard>
  );
}
