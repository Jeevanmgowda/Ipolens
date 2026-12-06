'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { Delete, Fingerprint, Lock } from 'lucide-react';

interface Props {
  /** Still checking whether the lock applies: show only the cover. */
  loading: boolean;
  userName?: string;
  pinLength: number;
  biometric: boolean;
  /** attemptsLeft is -1 when the PIN could not be checked (offline); `error` then says why. */
  onPin: (pin: string) => Promise<{ ok: boolean; attemptsLeft: number; error?: string }>;
  onBiometric: () => Promise<boolean>;
  onForgot: () => void;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

export function LockScreen({ loading, userName, pinLength, biometric, onPin, onBiometric, onForgot }: Props) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [shake, setShake] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const pinRef = useRef('');

  const updatePin = (next: string) => {
    pinRef.current = next;
    setPin(next);
  };

  useEffect(() => {
    if (!loading) rootRef.current?.focus();
  }, [loading]);

  const submit = useCallback(
    async (value: string) => {
      setChecking(true);
      const res = await onPin(value);
      setChecking(false);
      if (!res.ok) {
        pinRef.current = '';
        setPin('');
        setShake(true);
        window.setTimeout(() => setShake(false), 400);
        setError(
          res.error
            ? res.error
            : res.attemptsLeft > 0
            ? `Wrong PIN. ${res.attemptsLeft} attempt${res.attemptsLeft === 1 ? '' : 's'} left before you are signed out.`
            : 'Too many wrong PINs. Signing you out…'
        );
      }
    },
    [onPin]
  );

  const press = useCallback(
    (digit: string) => {
      if (checking) return;
      const prev = pinRef.current;
      if (prev.length >= pinLength) return;
      setError(null);
      const next = prev + digit;
      updatePin(next);
      if (next.length === pinLength) void submit(next);
    },
    [checking, pinLength, submit]
  );

  const backspace = useCallback(() => {
    if (!checking) updatePin(pinRef.current.slice(0, -1));
  }, [checking]);

  // Hardware / desktop keyboards.
  useEffect(() => {
    if (loading) return;
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        press(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        backspace();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [loading, press, backspace]);

  const useBiometric = async () => {
    setError(null);
    const ok = await onBiometric();
    if (!ok) setError('Not recognised. Try again or enter your PIN.');
  };

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="applock-title"
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-canvas px-4 py-8 focus:outline-none"
      style={{ paddingTop: 'max(2rem, env(safe-area-inset-top))', paddingBottom: 'max(2rem, env(safe-area-inset-bottom))' }}
    >
      <div className="flex w-full max-w-xs flex-col items-center">
        <div className="flex items-center gap-2">
          <Image src="/logo.png" alt="" width={28} height={28} className="brand-logo h-7 w-7 object-contain" priority />
          <span className="text-base font-semibold tracking-tight text-white">IPOLENS</span>
        </div>

        {loading ? (
          <div className="mt-10 h-6 w-6 rounded-full border-2 border-cyan-400 border-t-transparent animate-spin" aria-label="Loading" />
        ) : (
          <>
            <div className="mt-8 flex h-12 w-12 items-center justify-center rounded-full bg-white/[0.06]">
              <Lock className="h-5 w-5 text-cyan-300" aria-hidden="true" />
            </div>
            <h2 id="applock-title" className="mt-4 text-lg font-semibold text-white">
              Enter your PIN
            </h2>
            <p className="mt-1 text-xs text-slate-400">{userName ? `Welcome back, ${userName.split(' ')[0]}` : 'IPOLENS is locked'}</p>

            <div
              className={`mt-6 flex gap-3 ${shake ? 'animate-[applock-shake_0.4s_ease-in-out]' : ''}`}
              aria-label={`${pin.length} of ${pinLength} digits entered`}
              role="status"
            >
              {Array.from({ length: pinLength }, (_, i) => (
                <span
                  key={i}
                  className={`h-3.5 w-3.5 rounded-full border transition ${
                    i < pin.length ? 'border-cyan-300 bg-cyan-300' : 'border-white/30 bg-transparent'
                  }`}
                />
              ))}
            </div>

            <p role="alert" className="mt-4 min-h-[2.5rem] text-center text-xs leading-relaxed text-rose-300">
              {error}
            </p>

            <div className="mt-2 grid w-full grid-cols-3 gap-3">
              {KEYS.map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => press(k)}
                  disabled={checking}
                  className="h-16 rounded-2xl bg-white/[0.05] text-2xl font-medium text-white transition hover:bg-white/[0.09] active:bg-white/[0.14] disabled:opacity-50 cursor-pointer"
                >
                  {k}
                </button>
              ))}
              {biometric ? (
                <button
                  type="button"
                  onClick={useBiometric}
                  aria-label="Unlock with fingerprint or face"
                  className="flex h-16 items-center justify-center rounded-2xl text-cyan-300 transition hover:bg-white/[0.06] cursor-pointer"
                >
                  <Fingerprint className="h-7 w-7" />
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={() => press('0')}
                disabled={checking}
                className="h-16 rounded-2xl bg-white/[0.05] text-2xl font-medium text-white transition hover:bg-white/[0.09] active:bg-white/[0.14] disabled:opacity-50 cursor-pointer"
              >
                0
              </button>
              <button
                type="button"
                onClick={backspace}
                aria-label="Delete last digit"
                className="flex h-16 items-center justify-center rounded-2xl text-slate-300 transition hover:bg-white/[0.06] cursor-pointer"
              >
                <Delete className="h-6 w-6" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                if (confirm('Forgot your PIN? You will be signed out. Sign in again with Google or your password, then set a new PIN in Settings.')) onForgot();
              }}
              className="mt-6 text-xs font-medium text-cyan-400 hover:text-cyan-300 cursor-pointer"
            >
              Forgot PIN? Sign out
            </button>
          </>
        )}
      </div>
    </div>
  );
}
