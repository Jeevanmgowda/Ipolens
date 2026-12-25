'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/ui/Toast';
import { SettingsCard, SettingsRow, buttonClass, dangerButtonClass } from './SettingsCard';

interface Status {
  available: boolean;
  enabled: boolean;
  recoveryCodesLeft: number;
  canSetUp: boolean;
}

type Step = { name: 'idle' } | { name: 'scan'; secret: string; uri: string; qr: boolean[][] } | { name: 'codes'; codes: string[] } | { name: 'disable' };

async function call<T>(method: string, body?: object): Promise<{ data?: T; error?: string; signInAgain?: boolean }> {
  try {
    const res = await fetch('/api/user/two-factor', {
      method,
      cache: 'no-store',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body && JSON.stringify(body),
    });
    const json = await res.json();
    return res.ok && json.success ? { data: json.data } : { error: json.error || 'Something went wrong. Try again.', signInAgain: json.signInAgain };
  } catch {
    return { error: 'Could not reach the server. Try again.' };
  }
}

/** Dark on white whatever the theme: scanners need the contrast. */
function QrCode({ modules }: { modules: boolean[][] }) {
  const path = modules.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <svg viewBox={`0 0 ${modules.length} ${modules.length}`} role="img" aria-label="QR code for your authenticator app" className="h-44 w-44 rounded-lg" shapeRendering="crispEdges">
      <rect width="100%" height="100%" fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}

/** Settings → Two-factor: a second sign-in step with an authenticator app. */
export function TwoFactorSettings() {
  const { user, isLoading } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const [status, setStatus] = useState<Status | null>(null);
  const [step, setStep] = useState<Step>({ name: 'idle' });
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [signInAgain, setSignInAgain] = useState(false);
  const [busy, setBusy] = useState(false);
  const codesHeading = useRef<HTMLParagraphElement>(null);

  const load = useCallback(async () => {
    const res = await call<Status>('GET');
    if (res.data) setStatus(res.data);
    else setError(res.error ?? null);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads server data when the account is known
    if (user) void load();
  }, [user, load]);

  useEffect(() => {
    if (step.name === 'codes') codesHeading.current?.focus();
  }, [step.name]);

  const reset = () => {
    setStep({ name: 'idle' });
    setCode('');
    setError(null);
  };

  const start = async () => {
    setBusy(true);
    setError(null);
    const res = await call<{ secret: string; uri: string; qr: boolean[][] }>('POST');
    setBusy(false);
    if (res.data) setStep({ name: 'scan', ...res.data });
    else {
      setError(res.error ?? null);
      setSignInAgain(Boolean(res.signInAgain));
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    if (step.name === 'scan') {
      const res = await call<{ recoveryCodes: string[] }>('PUT', { code });
      if (res.data) {
        setStep({ name: 'codes', codes: res.data.recoveryCodes });
        setCode('');
        void load();
      } else setError(res.error ?? null);
    } else {
      const res = await call('DELETE', { code });
      if (res.error) setError(res.error);
      else {
        toast.success('Two-factor sign-in is off.');
        reset();
        void load();
      }
    }
    setBusy(false);
  };

  const copyCodes = async (codes: string[]) => {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      toast.success('Recovery codes copied.');
    } catch {
      toast.error('Could not copy. Select the codes and copy them yourself.');
    }
  };

  const errorText = error && (
    <p id="two-factor-error" role="alert" className="text-xs text-rose-300">
      {error}
    </p>
  );

  const codeForm = (label: string, submitLabel: string, danger = false) => (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <div>
        <label htmlFor="two-factor-code" className="mb-1 block text-xs font-medium text-slate-300">
          {label}
        </label>
        <input
          id="two-factor-code"
          autoComplete="one-time-code"
          inputMode={danger ? 'text' : 'numeric'}
          maxLength={24}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? 'two-factor-error' : undefined}
          className="w-full max-w-xs rounded-lg border border-white/10 bg-canvas px-3 py-2 font-mono text-base text-white focus:border-cyan-400 focus:outline-none focus:ring-1 focus:ring-cyan-400/50"
        />
      </div>
      {errorText}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || code.trim().length < 6} className={danger ? dangerButtonClass : buttonClass}>
          {busy ? 'Checking…' : submitLabel}
        </button>
        <button type="button" onClick={reset} className={buttonClass}>
          Cancel
        </button>
      </div>
    </form>
  );

  return (
    <SettingsCard id="two-factor" title="Two-factor sign-in">
      {isLoading || (user && !status && !error) ? (
        <div className="px-5 py-4 text-sm text-slate-400">Loading…</div>
      ) : !user ? (
        <SettingsRow label="Two-factor sign-in" hint="Sign in to protect your account with an authenticator app." />
      ) : (
        <>
          <SettingsRow
            label={status?.enabled ? 'On' : 'Off'}
            hint={
              status?.enabled
                ? `Signing in needs a code from your authenticator app. ${status.recoveryCodesLeft} recovery ${status.recoveryCodesLeft === 1 ? 'code' : 'codes'} left.`
                : status && !status.available
                  ? 'Not available on this server.'
                  : 'Ask for a code from an authenticator app when you sign in with a password or Google.'
            }
          >
            {step.name === 'idle' && status?.canSetUp && (
              <button type="button" className={buttonClass} disabled={busy} onClick={start}>
                Turn on
              </button>
            )}
            {step.name === 'idle' && status?.enabled && (
              <button type="button" className={dangerButtonClass} onClick={() => setStep({ name: 'disable' })}>
                Turn off
              </button>
            )}
          </SettingsRow>

          {step.name === 'idle' && error && (
            <div className="flex flex-wrap items-center gap-3 px-5 py-4">
              {errorText}
              <button type="button" className={buttonClass} onClick={signInAgain ? () => router.push('/signin?redirect=/settings%23two-factor') : load}>
                {signInAgain ? 'Sign in again' : 'Retry'}
              </button>
            </div>
          )}

          {step.name === 'scan' && (
            <div className="space-y-4 px-5 py-4">
              <p className="text-sm text-slate-300">
                Scan this with an authenticator app such as Google Authenticator, then enter the 6-digit code it shows.
              </p>
              <QrCode modules={step.qr} />
              <p className="text-xs text-slate-400">
                On this phone?{' '}
                <a href={step.uri} className="text-cyan-400 underline underline-offset-2">
                  Open your authenticator app
                </a>
                , or enter this key by hand:
                <span className="mt-1 block break-all font-mono text-slate-200">{step.secret.match(/.{1,4}/g)?.join(' ')}</span>
              </p>
              {codeForm('6-digit code', 'Turn on')}
            </div>
          )}

          {step.name === 'codes' && (
            <div className="space-y-3 px-5 py-4">
              <p ref={codesHeading} tabIndex={-1} className="text-sm font-semibold text-white focus:outline-none">
                Save your recovery codes
              </p>
              <p className="text-xs text-slate-400">
                Two-factor sign-in is on and your other devices were signed out. Each code signs you in once if you lose your phone. They are not shown again.
              </p>
              <ul className="grid max-w-md grid-cols-1 gap-1 font-mono text-sm text-slate-200 sm:grid-cols-2">
                {step.codes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              <div className="flex gap-2">
                <button type="button" className={buttonClass} onClick={() => copyCodes(step.codes)}>
                  Copy codes
                </button>
                <button type="button" className={buttonClass} onClick={reset}>
                  I have saved them
                </button>
              </div>
            </div>
          )}

          {step.name === 'disable' && <div className="px-5 py-4">{codeForm('Authenticator or recovery code', 'Turn off', true)}</div>}
        </>
      )}
    </SettingsCard>
  );
}
