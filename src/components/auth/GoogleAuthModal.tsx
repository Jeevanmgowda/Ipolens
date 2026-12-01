'use client';

import React, { useState, useEffect, useRef } from 'react';
import { GoogleAuthPayload, InvestorCategory } from '@/types/auth';
import { X, Shield, Lock, AlertCircle, CreditCard, RefreshCw } from 'lucide-react';

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (config: Record<string, unknown>) => void;
          renderButton: (parent: HTMLElement, options: Record<string, unknown>) => void;
          cancel?: () => void;
        };
      };
    };
  }
}

interface GoogleAuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectAccount: (payload: GoogleAuthPayload) => Promise<void>;
  isLoading?: boolean;
  mode?: 'signup' | 'signin';
  defaultInvestorCategory?: InvestorCategory;
  defaultPrimaryPan?: string;
}

const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/**
 * Google Sign-In / Sign-Up modal backed strictly by Google Identity Services (GIS)
 * and server-side RS256 ID-token + HttpOnly-nonce verification.
 * Contains zero hardcoded accounts, zero demo fallbacks, and zero client-parsed identity claims.
 */
const GoogleAuthModalInner: React.FC<GoogleAuthModalProps> = ({
  onClose,
  onSelectAccount,
  isLoading = false,
  mode = 'signin',
  defaultInvestorCategory = 'Retail',
  defaultPrimaryPan = '',
}) => {
  const googleBtnContainerRef = useRef<HTMLDivElement>(null);
  const onSelectRef = useRef(onSelectAccount);

  const [investorCategory, setInvestorCategory] = useState<InvestorCategory>(defaultInvestorCategory);
  const [primaryPan, setPrimaryPan] = useState<string>(defaultPrimaryPan);
  const investorCategoryRef = useRef(investorCategory);
  const primaryPanRef = useRef(primaryPan);

  useEffect(() => {
    onSelectRef.current = onSelectAccount;
    investorCategoryRef.current = investorCategory;
    primaryPanRef.current = primaryPan;
  }, [onSelectAccount, investorCategory, primaryPan]);

  const [nonceState, setNonceState] = useState<{
    status: 'loading' | 'ready' | 'unconfigured' | 'error';
    nonce: string | null;
    clientId: string | null;
    error: string | null;
  }>({ status: 'loading', nonce: null, clientId: null, error: null });
  const [retryTick, setRetryTick] = useState(0);

  const [isGsiLoaded, setIsGsiLoaded] = useState<boolean>(
    () => typeof window !== 'undefined' && Boolean(window.google?.accounts?.id)
  );
  const [gsiError, setGsiError] = useState<string | null>(null);
  const [panError, setPanError] = useState<string | null>(null);

  // Close on Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isLoading) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isLoading, onClose]);

  // Issue a fresh one-time HttpOnly nonce whenever the modal opens or user retries
  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/google/nonce', { cache: 'no-store', credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((json) => {
        if (cancelled) return;
        const clientId =
          (typeof json?.clientId === 'string' && json.clientId) ||
          process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ||
          '';
        const isConfigured = Boolean(
          json?.configured &&
            clientId &&
            !clientId.includes('your_') &&
            clientId.includes('.apps.googleusercontent.com')
        );
        if (!isConfigured) {
          setNonceState({ status: 'unconfigured', nonce: null, clientId: null, error: null });
          return;
        }
        if (!json?.nonce) {
          setNonceState({
            status: 'error',
            nonce: null,
            clientId: null,
            error: 'Server did not issue a Google sign-in nonce. Please retry.',
          });
          return;
        }
        setNonceState({ status: 'ready', nonce: json.nonce, clientId, error: null });
      })
      .catch(() => {
        if (!cancelled) {
          setNonceState({
            status: 'error',
            nonce: null,
            clientId: null,
            error: 'Could not initialize Google sign-in session. Please try again.',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [retryTick]);

  // Dynamically load the official Google Identity Services script only when configured
  useEffect(() => {
    if (nonceState.status !== 'ready') return;

    if (window.google?.accounts?.id) {
      queueMicrotask(() => setIsGsiLoaded(true));
      return;
    }

    const scriptId = 'google-identity-services-script';
    let script = document.getElementById(scriptId) as HTMLScriptElement | null;
    const onLoad = () => {
      setGsiError(null);
      setIsGsiLoaded(true);
    };
    const onErr = () => {
      setGsiError('Unable to load Google Identity Services. Check your network or content blocker.');
    };

    if (!script) {
      script = document.createElement('script');
      script.id = scriptId;
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.addEventListener('load', onLoad);
      script.addEventListener('error', onErr);
      document.body.appendChild(script);
    } else {
      script.addEventListener('load', onLoad);
      script.addEventListener('error', onErr);
      if (window.google?.accounts?.id) queueMicrotask(onLoad);
    }

    return () => {
      script?.removeEventListener('load', onLoad);
      script?.removeEventListener('error', onErr);
    };
  }, [nonceState.status]);

  // Initialize GIS and render the official Google button
  useEffect(() => {
    if (
      nonceState.status !== 'ready' ||
      !nonceState.clientId ||
      !nonceState.nonce ||
      !isGsiLoaded ||
      !window.google?.accounts?.id
    ) {
      return;
    }

    try {
      window.google.accounts.id.initialize({
        client_id: nonceState.clientId,
        nonce: nonceState.nonce,
        ux_mode: 'popup',
        auto_select: false,
        cancel_on_tap_outside: true,
        callback: async (response: { credential?: string }) => {
          if (!response?.credential) {
            setGsiError('Google did not return a signed credential.');
            return;
          }
          const cleanPan = primaryPanRef.current.trim().toUpperCase();
          if (cleanPan && !PAN_PATTERN.test(cleanPan)) {
            setPanError('Invalid PAN format. Expected 10 characters like ABCDE1234F (or leave blank).');
            return;
          }
          setPanError(null);
          setGsiError(null);
          await onSelectRef.current({
            credential: response.credential,
            investorCategory: investorCategoryRef.current,
            primaryPan: cleanPan || undefined,
          });
        },
      });

      if (googleBtnContainerRef.current) {
        googleBtnContainerRef.current.innerHTML = '';
        window.google.accounts.id.renderButton(googleBtnContainerRef.current, {
          type: 'standard',
          theme: 'filled_black',
          size: 'large',
          text: mode === 'signup' ? 'signup_with' : 'signin_with',
          shape: 'rectangular',
          logo_alignment: 'left',
          width: 340,
        });
      }
    } catch (err) {
      console.warn('[GoogleAuthModal] GIS init failed:', err);
      queueMicrotask(() => {
        setGsiError('Could not render Google Sign-In button. Please try email sign-in or reload.');
      });
    }

    return () => {
      window.google?.accounts?.id?.cancel?.();
    };
  }, [nonceState.status, nonceState.clientId, nonceState.nonce, isGsiLoaded, mode]);

  const handleRetry = () => {
    setGsiError(null);
    setNonceState({ status: 'loading', nonce: null, clientId: null, error: null });
    setRetryTick((tick) => tick + 1);
  };

  const displayError = panError || gsiError || nonceState.error;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby="google-auth-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isLoading) onClose();
      }}
    >
      <div className="relative w-full max-w-md rounded-2xl bg-[#0b1222] border border-white/15 p-6 shadow-2xl space-y-5 text-slate-100">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white flex items-center justify-center shadow-md p-2 shrink-0">
              <svg className="w-6 h-6" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                />
                <path
                  fill="#34A853"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                />
              </svg>
            </div>
            <div>
              <h3 id="google-auth-modal-title" className="text-base font-bold text-white tracking-tight">
                {mode === 'signup' ? 'Register with Google' : 'Sign in with Google'}
              </h3>
              <p className="text-xs text-slate-400">
                Cryptographically verified OAuth 2.0 ID token
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isLoading}
            aria-label="Close Google authorization modal"
            className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white transition cursor-pointer disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {displayError && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
            <span>{displayError}</span>
          </div>
        )}

        {nonceState.status === 'loading' && (
          <div className="py-8 flex flex-col items-center justify-center gap-3 text-xs text-slate-400">
            <div className="w-5 h-5 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin" />
            <span>Preparing secure Google session...</span>
          </div>
        )}

        {nonceState.status === 'unconfigured' && (
          <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/25 space-y-2.5 text-xs">
            <div className="flex items-center gap-2 font-semibold text-amber-300">
              <Lock className="w-4 h-4 shrink-0" />
              <span>Google OAuth is not configured on this server</span>
            </div>
            <p className="text-slate-300 leading-relaxed">
              For security, IPOLENS only accepts signed Google ID tokens verified against Google&rsquo;s public keys. Add{' '}
              <code className="text-cyan-300">GOOGLE_CLIENT_ID</code> (and{' '}
              <code className="text-cyan-300">NEXT_PUBLIC_GOOGLE_CLIENT_ID</code>) to{' '}
              <code className="text-slate-200">.env.local</code>, or use email and password authentication.
            </p>
          </div>
        )}

        {nonceState.status === 'error' && (
          <div className="flex justify-center py-2">
            <button
              type="button"
              onClick={handleRetry}
              className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white flex items-center gap-2 transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry Google Initialization</span>
            </button>
          </div>
        )}

        {nonceState.status === 'ready' && (
          <div className="space-y-4">
            {mode === 'signup' && (
              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-white/10 space-y-3">
                <p className="text-[11px] font-medium text-slate-300">
                  Account preferences (saved to your database profile on sign-up)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-medium text-slate-400 mb-1">
                      Investor Category
                    </label>
                    <select
                      value={investorCategory}
                      onChange={(e) => setInvestorCategory(e.target.value as InvestorCategory)}
                      disabled={isLoading}
                      className="w-full px-2.5 py-1.5 bg-slate-950 border border-white/15 rounded-lg text-xs text-white focus:outline-none focus:border-cyan-500 cursor-pointer"
                    >
                      <option value="Retail">Retail (≤ ₹2L)</option>
                      <option value="sNII">sNII (₹2L – 10L)</option>
                      <option value="bNII">bNII (&gt; ₹10L)</option>
                      <option value="Institutional">Institutional (QIB)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-medium text-slate-400 mb-1">
                      Primary PAN (Optional)
                    </label>
                    <div className="relative">
                      <CreditCard className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        maxLength={10}
                        placeholder="ABCDE1234F"
                        value={primaryPan}
                        disabled={isLoading}
                        onChange={(e) => {
                          const val = e.target.value.toUpperCase();
                          setPrimaryPan(val);
                          if (!val.trim() || PAN_PATTERN.test(val.trim())) setPanError(null);
                        }}
                        className="w-full pl-8 pr-2.5 py-1.5 bg-slate-950 border border-white/15 rounded-lg text-xs text-white font-mono uppercase placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-col items-center justify-center py-2 min-h-[52px]">
              {isLoading ? (
                <div className="flex items-center gap-2 text-xs text-cyan-300 py-2">
                  <div className="w-4 h-4 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin" />
                  <span>Verifying Google token &amp; saving session...</span>
                </div>
              ) : (
                <div ref={googleBtnContainerRef} className="min-h-[44px] flex items-center justify-center" />
              )}
              {!isGsiLoaded && !gsiError && !isLoading && (
                <span className="text-[11px] text-slate-400 mt-1">Loading Google Sign-In button...</span>
              )}
            </div>
          </div>
        )}

        {/* Security & Privacy Notice */}
        <div className="flex items-start gap-2.5 text-[11px] text-slate-400 leading-relaxed bg-white/[0.03] p-3 rounded-xl border border-white/10">
          <Shield className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>
            Google shares only your verified name, email, and profile avatar via a nonce-bound RS256 ID token.
            Your session is stored in an <code className="text-slate-300">HttpOnly</code> cookie backed by PostgreSQL.
          </span>
        </div>

        <div className="flex justify-end pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={isLoading}
            className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white font-medium text-xs transition cursor-pointer disabled:opacity-50"
          >
            {nonceState.status === 'unconfigured' ? 'Use Email & Password' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  );
};

export const GoogleAuthModal: React.FC<GoogleAuthModalProps> = (props) => {
  if (!props.isOpen) return null;
  return <GoogleAuthModalInner {...props} />;
};
