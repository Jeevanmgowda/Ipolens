'use client';

import { useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';

/** Second sign-in step: a code from the authenticator app, or a recovery code. */
export function TwoFactorStep({ onSignedIn, onRestart }: { onSignedIn: () => void; onRestart: (message?: string) => void }) {
  const { verifyTwoFactor } = useAuth();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (code.trim().length < 6) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setBusy(true);
    setError(null);
    const res = await verifyTwoFactor(code);
    setBusy(false);
    if (res.success) onSignedIn();
    else if (res.restart) onRestart(res.error);
    else {
      setCode('');
      setError(res.error ?? 'That code is not right.');
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div className="space-y-1">
        <h2 className="text-xl font-semibold tracking-tight text-white">Enter your code</h2>
        <p className="text-xs text-slate-400">Open your authenticator app for the 6-digit code, or use a recovery code.</p>
      </div>
      {error && (
        <div id="signin-code-error" role="alert" className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}
      <div>
        <label htmlFor="signin-code" className="mb-1.5 block text-xs font-medium text-slate-300">
          Authenticator or recovery code
        </label>
        <input
          id="signin-code"
          autoFocus
          autoComplete="one-time-code"
          maxLength={24}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? 'signin-code-error' : undefined}
          className="w-full rounded-xl border border-white/10 bg-canvas px-3.5 py-2.5 font-mono text-base text-white transition focus:border-cyan-400 focus:outline-none focus:ring-1 focus:ring-cyan-400/50"
        />
      </div>
      <button
        type="submit"
        disabled={busy}
        className="w-full cursor-pointer rounded-xl bg-cyan-400 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-cyan-300 disabled:opacity-50"
      >
        {busy ? 'Checking…' : 'Verify'}
      </button>
      <button type="button" onClick={() => onRestart()} className="w-full cursor-pointer text-center text-xs text-slate-400 hover:text-white">
        Back to sign in
      </button>
    </form>
  );
}
