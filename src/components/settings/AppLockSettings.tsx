'use client';

import React, { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useAppLock } from '@/context/AppLockContext';
import { useToast } from '@/components/ui/Toast';
import { SettingsCard, SettingsRow, Switch, buttonClass, dangerButtonClass } from './SettingsCard';
import {
  AUTO_LOCK_OPTIONS,
  DEFAULT_AUTO_LOCK_SECONDS,
  PIN_MAX_LENGTH,
  PIN_MIN_LENGTH,
  isBiometricAvailable,
  newPinProblem,
} from '@/lib/client/appLock';

type Mode = null | 'setup' | 'change' | 'disable';

const pinInputClass =
  'w-full max-w-[12rem] rounded-lg border border-white/10 bg-canvas px-3 py-2 font-mono text-lg tracking-[0.4em] text-white placeholder-slate-600 focus:border-cyan-400 focus:outline-none focus:ring-1 focus:ring-cyan-400/50';

function PinField({ id, label, value, onChange, autoFocus }: { id: string; label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-slate-300">
        {label}
      </label>
      <input
        id={id}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={PIN_MAX_LENGTH}
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, PIN_MAX_LENGTH))}
        className={pinInputClass}
        placeholder="••••"
      />
    </div>
  );
}

/** Settings → Security: PIN app lock, auto-lock time and fingerprint / Face ID. */
export function AppLockSettings() {
  const { user, isLoading } = useAuth();
  const lock = useAppLock();
  const toast = useToast();
  const [mode, setMode] = useState<Mode>(null);
  const [current, setCurrent] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [autoLock, setAutoLock] = useState(DEFAULT_AUTO_LOCK_SECONDS);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [bioAvailable, setBioAvailable] = useState(false);

  useEffect(() => {
    void isBiometricAvailable().then(setBioAvailable);
  }, []);

  const reset = () => {
    setMode(null);
    setCurrent('');
    setPin('');
    setConfirmPin('');
    setError(null);
  };

  const validateNewPin = (): string | null => {
    const problem = newPinProblem(pin);
    if (problem) return problem;
    if (pin !== confirmPin) return 'The two PINs do not match.';
    return null;
  };
  /** Right after a password or Google sign-in the old PIN is not needed (forgotten-PIN reset). */
  const needsCurrent = !lock.canResetWithoutPin;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'setup') {
        const problem = validateNewPin();
        if (problem) return setError(problem);
        const res = await lock.enable(pin, autoLock);
        if (!res.ok) return setError(res.error);
        toast.success('App lock is on for your account, on every device you sign in on.');
        reset();
      } else if (mode === 'change') {
        const problem = validateNewPin();
        if (problem) return setError(problem);
        const res = await lock.changePin(current, pin);
        if (!res.ok) return setError(res.error);
        toast.success('PIN changed.');
        reset();
      } else if (mode === 'disable') {
        const res = await lock.disable(current);
        if (!res.ok) return setError(res.error);
        toast.success('App lock turned off on all your devices.');
        reset();
      }
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const toggleBiometric = async (next: boolean) => {
    if (!next) {
      lock.disableBiometric();
      toast.success('Fingerprint / Face ID unlock turned off.');
      return;
    }
    try {
      await lock.enableBiometric();
      toast.success('Fingerprint / Face ID unlock is on.');
    } catch {
      toast.error('Could not set up fingerprint / Face ID on this device.');
    }
  };

  return (
    <SettingsCard id="security" title="App lock">
      {isLoading || (user && !lock.ready) ? (
        <div className="px-5 py-4 text-sm text-slate-400">Loading…</div>
      ) : !user ? (
        <SettingsRow label="App lock" hint="Sign in to lock IPOLENS with a PIN." />
      ) : (
        <>
          <SettingsRow
            label="Lock with PIN"
            hint="One PIN for your account: IPOLENS asks for it on every device you sign in on, when the app is opened or comes back from the background. 5 wrong PINs in a row sign that device out."
          >
            <Switch
              checked={lock.enabled || mode === 'setup'}
              label="Lock with PIN"
              disabled={busy}
              onChange={(next) => {
                reset();
                if (next && !lock.enabled) setMode('setup');
                if (!next && lock.enabled) setMode('disable');
              }}
            />
          </SettingsRow>

          {mode && (
            <form onSubmit={submit} className="space-y-3 px-5 py-4" noValidate>
              {(mode === 'change' || mode === 'disable') && needsCurrent && (
                <PinField id="applock-current" label="Current PIN" value={current} onChange={setCurrent} autoFocus />
              )}
              {(mode === 'change' || mode === 'disable') && !needsCurrent && (
                <p className="text-xs text-slate-400">You signed in a few minutes ago, so your old PIN is not needed.</p>
              )}
              {(mode === 'setup' || mode === 'change') && (
                <>
                  <PinField id="applock-new" label={`New PIN (${PIN_MIN_LENGTH}–${PIN_MAX_LENGTH} digits)`} value={pin} onChange={setPin} autoFocus={mode === 'setup' || !needsCurrent} />
                  <PinField id="applock-confirm" label="Confirm PIN" value={confirmPin} onChange={setConfirmPin} />
                </>
              )}
              {mode === 'setup' && (
                <div>
                  <label htmlFor="applock-timeout-setup" className="mb-1 block text-xs font-medium text-slate-300">
                    Lock automatically
                  </label>
                  <select
                    id="applock-timeout-setup"
                    value={autoLock}
                    onChange={(e) => setAutoLock(Number(e.target.value))}
                    className="rounded-lg border border-white/10 bg-canvas px-3 py-2 text-sm text-slate-200"
                  >
                    {AUTO_LOCK_OPTIONS.map((o) => (
                      <option key={o.seconds} value={o.seconds}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {error && (
                <p role="alert" className="text-xs text-rose-300">
                  {error}
                </p>
              )}
              <div className="flex gap-2 pt-1">
                <button type="submit" disabled={busy} className={mode === 'disable' ? dangerButtonClass : buttonClass}>
                  {mode === 'setup' ? 'Turn on app lock' : mode === 'change' ? 'Change PIN' : 'Turn off app lock'}
                </button>
                <button type="button" onClick={reset} className={buttonClass}>
                  Cancel
                </button>
              </div>
            </form>
          )}

          {lock.enabled && !mode && (
            <>
              <SettingsRow label="Lock automatically" hint="How long IPOLENS can stay in the background before it asks for the PIN again.">
                <select
                  aria-label="Lock automatically"
                  value={lock.autoLockSeconds}
                  onChange={async (e) => {
                    const res = await lock.setAutoLock(Number(e.target.value));
                    if (res.ok) toast.success('Auto-lock updated on all your devices.');
                    else toast.error(res.error);
                  }}
                  className="rounded-lg border border-white/10 bg-canvas px-3 py-1.5 text-sm text-slate-200"
                >
                  {AUTO_LOCK_OPTIONS.map((o) => (
                    <option key={o.seconds} value={o.seconds}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </SettingsRow>
              <SettingsRow
                label="Fingerprint / Face ID"
                hint={bioAvailable ? 'Unlock with this device’s biometrics. Set up separately on each device; your PIN still works everywhere.' : 'Not available in this browser or on this device.'}
              >
                <Switch checked={lock.biometricEnabled} label="Fingerprint / Face ID" disabled={!bioAvailable} onChange={toggleBiometric} />
              </SettingsRow>
              <SettingsRow label="PIN">
                <button type="button" className={buttonClass} onClick={() => { reset(); setMode('change'); }}>
                  {needsCurrent ? 'Change PIN' : 'Set a new PIN'}
                </button>
                <button type="button" className={buttonClass} onClick={lock.lockNow}>
                  Lock now
                </button>
              </SettingsRow>
            </>
          )}
        </>
      )}
    </SettingsCard>
  );
}
