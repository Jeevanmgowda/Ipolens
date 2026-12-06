'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertCircle, ArrowRight, MessageSquareText, Pencil, Smartphone, User as UserIcon } from 'lucide-react';
import { useAuth, type OtpPurpose } from '@/context/AuthContext';

type Step = 'phone' | 'code' | 'profile';

interface Props {
  /** 'signin' signs in or creates an account; 'link' adds the number to the signed-in account. */
  purpose?: OtpPurpose;
  /** Called after a successful sign-in / link. `created` is true for a brand-new account. */
  onSuccess: (result: { created: boolean }) => void;
  /** Sign-in only: show the "keep me signed in" option. */
  showRememberMe?: boolean;
  /** Compact layout for the settings page. */
  compact?: boolean;
}

const inputClass =
  'w-full bg-canvas border border-white/10 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400/50 transition';
const primaryButton =
  'w-full py-2.5 px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-semibold text-sm transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';

function Spinner() {
  return <div className="w-4 h-4 border-2 border-slate-950 border-t-transparent rounded-full animate-spin" />;
}

/** Mobile number + SMS one-time code. Works for sign-in, sign-up and linking a number. */
export function PhoneOtpForm({ purpose = 'signin', onSuccess, showRememberMe = false, compact = false }: Props) {
  const { sendOtp, verifyOtp } = useAuth();
  const [step, setStep] = useState<Step>('phone');
  const [phone, setPhone] = useState('');
  const [maskedPhone, setMaskedPhone] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);

  // Resend countdown.
  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  useEffect(() => {
    if (step === 'code') codeRef.current?.focus();
    if (step === 'profile') nameRef.current?.focus();
  }, [step]);

  // Stop listening for an SMS (WebOTP) when the form goes away.
  const webOtpAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => webOtpAbortRef.current?.abort(), []);

  /** Android Chrome: read the code straight from the SMS (WebOTP) when the message carries the domain line. */
  const listenForSmsCode = () => {
    if (typeof window === 'undefined' || !('OTPCredential' in window)) return;
    webOtpAbortRef.current?.abort();
    const ac = new AbortController();
    webOtpAbortRef.current = ac;
    (navigator.credentials as CredentialsContainer)
      .get({ otp: { transport: ['sms'] }, signal: ac.signal } as CredentialRequestOptions)
      .then((cred) => {
        const otp = (cred as unknown as { code?: string } | null)?.code;
        if (otp && /^\d{6}$/.test(otp)) {
          setCode(otp);
          void submitCode(otp);
        }
      })
      .catch(() => {});
  };

  const digitsOnly = (v: string) => v.replace(/\D/g, '');

  const requestCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setError(null);
    setInfo(null);
    const local = digitsOnly(phone).replace(/^91(?=\d{10}$)/, '');
    if (!/^[6-9]\d{9}$/.test(local)) {
      setError('Enter a valid 10-digit Indian mobile number.');
      return;
    }
    setLoading(true);
    const res = await sendOtp(`+91${local}`, purpose);
    setLoading(false);
    if (res.resendInSeconds) setResendIn(res.resendInSeconds);
    if (!res.success) {
      setError(res.error || 'Could not send the code.');
      return;
    }
    setMaskedPhone(res.phone || `+91 ${local}`);
    setCode('');
    setStep('code');
    listenForSmsCode();
    setInfo(`We sent a 6-digit code to ${res.phone || `+91 ${local}`}.`);
  };

  const submitCode = async (e?: React.FormEvent | string) => {
    const value = typeof e === 'string' ? e : code;
    if (e && typeof e !== 'string') e.preventDefault();
    if (submittingRef.current) return;
    setError(null);
    if (!/^\d{6}$/.test(value)) {
      setError('Enter the 6-digit code from the SMS.');
      return;
    }
    if (step === 'profile') {
      if (name.trim().length < 2) {
        setError('Enter your full name (at least 2 characters).');
        return;
      }
      if (!termsAccepted) {
        setError('Accept the terms of service to create your account.');
        return;
      }
    }
    submittingRef.current = true;
    setLoading(true);
    const local = digitsOnly(phone).replace(/^91(?=\d{10}$)/, '');
    const res = await verifyOtp({
      phone: `+91${local}`,
      code: value,
      purpose,
      rememberMe,
      ...(step === 'profile' ? { name: name.trim(), termsAccepted } : {}),
    });
    setLoading(false);
    submittingRef.current = false;
    if (res.needsProfile) {
      setInfo('Number verified. This number is new to IPOLENS: add your name to create your account.');
      setStep('profile');
      return;
    }
    if (!res.success) {
      setError(res.error || 'Verification failed.');
      if (/expired|new code/i.test(res.error || '')) setCode('');
      return;
    }
    onSuccess({ created: !!res.created });
  };

  const changeNumber = () => {
    setStep('phone');
    setCode('');
    setError(null);
    setInfo(null);
  };

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4'}>
      {error && (
        <div role="alert" className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-rose-300 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
          <span className="leading-relaxed">{error}</span>
        </div>
      )}
      {info && !error && (
        <p role="status" className="text-xs text-emerald-300 leading-relaxed">
          {info}
        </p>
      )}

      {step === 'phone' ? (
        <form onSubmit={requestCode} className={compact ? 'space-y-3' : 'space-y-4'} noValidate>
          <div>
            <label htmlFor={`otp-phone-${purpose}`} className="block text-xs font-medium text-slate-300 mb-1.5">
              Mobile number
            </label>
            <div className="relative flex items-stretch">
              <span className="flex items-center gap-1.5 rounded-l-xl border border-r-0 border-white/10 bg-white/[0.04] px-3 text-sm text-slate-300 select-none">
                <Smartphone className="w-4 h-4 text-slate-500" aria-hidden="true" />
                +91
              </span>
              <input
                id={`otp-phone-${purpose}`}
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                maxLength={14}
                placeholder="98765 43210"
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/[^\d\s+]/g, ''))}
                className={`${inputClass} rounded-l-none px-3.5 py-2.5 tracking-wide`}
              />
            </div>
            <p className="mt-1.5 text-[11px] text-slate-500">We&rsquo;ll text you a 6-digit code. Indian numbers only.</p>
          </div>
          <button type="submit" disabled={loading || resendIn > 0} className={primaryButton}>
            {loading ? (
              <>
                <Spinner />
                <span>Sending code…</span>
              </>
            ) : resendIn > 0 ? (
              <span>Send code in {resendIn}s</span>
            ) : (
              <>
                <span>Send OTP</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>
      ) : (
        <form onSubmit={submitCode} className={compact ? 'space-y-3' : 'space-y-4'} noValidate>
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor={`otp-code-${purpose}`} className="text-xs font-medium text-slate-300">
                Code sent to <span className="font-mono text-slate-200">{maskedPhone}</span>
              </label>
              <button
                type="button"
                onClick={changeNumber}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-cyan-400 hover:text-cyan-300 cursor-pointer"
              >
                <Pencil className="w-3 h-3" aria-hidden="true" /> Change
              </button>
            </div>
            <div className="relative">
              <MessageSquareText className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={codeRef}
                id={`otp-code-${purpose}`}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                placeholder="••••••"
                value={code}
                disabled={step === 'profile'}
                onChange={(e) => {
                  const next = digitsOnly(e.target.value).slice(0, 6);
                  setCode(next);
                  // Submit as soon as all six digits are in (typed, pasted or autofilled).
                  if (next.length === 6 && step === 'code') void submitCode(next);
                }}
                className={`${inputClass} pl-10 pr-3.5 py-2.5 font-mono text-lg tracking-[0.5em] disabled:opacity-60`}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
              <span>Code expires in 5 minutes.</span>
              <button
                type="button"
                onClick={() => void requestCode()}
                disabled={resendIn > 0 || loading || step === 'profile'}
                className="font-medium text-cyan-400 hover:text-cyan-300 disabled:text-slate-500 disabled:cursor-not-allowed cursor-pointer"
              >
                {resendIn > 0 ? `Resend in ${resendIn}s` : 'Resend code'}
              </button>
            </div>
          </div>

          {step === 'profile' && (
            <>
              <div>
                <label htmlFor={`otp-name-${purpose}`} className="block text-xs font-medium text-slate-300 mb-1.5">
                  Full name
                </label>
                <div className="relative">
                  <UserIcon className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={nameRef}
                    id={`otp-name-${purpose}`}
                    type="text"
                    autoComplete="name"
                    maxLength={100}
                    placeholder="As on your PAN"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className={`${inputClass} pl-10 pr-3.5 py-2.5`}
                  />
                </div>
              </div>
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={termsAccepted}
                  onChange={(e) => setTermsAccepted(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded bg-canvas border-white/20 text-cyan-400 focus:ring-cyan-400/40 focus:ring-offset-0 cursor-pointer"
                />
                <span className="text-xs text-slate-400 leading-relaxed">
                  I agree to the{' '}
                  <Link href="/terms" className="text-cyan-400 hover:text-cyan-300">terms of service</Link> and{' '}
                  <Link href="/disclaimer" className="text-cyan-400 hover:text-cyan-300">SEBI disclosures</Link>.
                </span>
              </label>
            </>
          )}

          {showRememberMe && purpose === 'signin' && (
            <label className="flex items-center gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                className="h-4 w-4 rounded bg-canvas border-white/20 text-cyan-400 focus:ring-cyan-400/40 focus:ring-offset-0 cursor-pointer"
              />
              <span className="text-xs text-slate-400">Keep me signed in for 30 days on this device</span>
            </label>
          )}

          <button type="submit" disabled={loading || code.length !== 6} className={primaryButton}>
            {loading ? (
              <>
                <Spinner />
                <span>Verifying…</span>
              </>
            ) : (
              <>
                <span>{step === 'profile' ? 'Create account' : purpose === 'link' ? 'Verify number' : 'Verify & sign in'}</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>
      )}
    </div>
  );
}
