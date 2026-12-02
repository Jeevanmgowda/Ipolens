'use client';

import React, { useState, useEffect, useRef } from 'react';
import { GoogleAuthPayload, InvestorCategory } from '@/types/auth';
import { X, Shield, CreditCard, AlertCircle, Lock, RefreshCw, CheckCircle2 } from 'lucide-react';
import { GoogleGIcon } from './GoogleGIcon';

interface GoogleIdentityAccountsId {
  initialize: (config: {
    client_id: string;
    nonce?: string;
    callback: (response: { credential?: string }) => void;
    ux_mode?: 'popup' | 'redirect';
    auto_select?: boolean;
    cancel_on_tap_outside?: boolean;
  }) => void;
  renderButton: (
    parent: HTMLElement,
    options: {
      type?: 'standard' | 'icon';
      theme?: 'outline' | 'filled_blue' | 'filled_black';
      size?: 'large' | 'medium' | 'small';
      text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
      shape?: 'rectangular' | 'pill' | 'circle' | 'square';
      logo_alignment?: 'left' | 'center';
      width?: number;
    }
  ) => void;
  cancel?: () => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleIdentityAccountsId;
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
  error?: string | null;
  onRetry?: () => void;
}

const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])';

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) =>
      !el.hasAttribute('disabled') &&
      el.tabIndex !== -1 &&
      !el.closest('[hidden], [inert], [aria-hidden="true"]')
  );
}

const GoogleAuthModalInner: React.FC<GoogleAuthModalProps> = ({
  onClose,
  onSelectAccount,
  isLoading = false,
  mode = 'signin',
  defaultInvestorCategory = 'Retail',
  defaultPrimaryPan = '',
  error = null,
  onRetry,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const googleBtnContainerRef = useRef<HTMLDivElement>(null);
  const onSelectRef = useRef(onSelectAccount);
  const isMountedRef = useRef(true);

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
    nonceSlot: string | null;
    clientId: string | null;
    error: string | null;
  }>({ status: 'loading', nonce: null, nonceSlot: null, clientId: null, error: null });
  const [retryTick, setRetryTick] = useState(0);
  const nonceSlotRef = useRef<string | null>(null);

  useEffect(() => {
    nonceSlotRef.current = nonceState.nonceSlot;
  }, [nonceState.nonceSlot]);

  const [isGsiLoaded, setIsGsiLoaded] = useState<boolean>(
    () => typeof window !== 'undefined' && Boolean(window.google?.accounts?.id)
  );
  const [gsiRetryTick, setGsiRetryTick] = useState(0);
  const [nonceConsumed, setNonceConsumed] = useState(false);
  const [gsiError, setGsiError] = useState<string | null>(null);
  const [panError, setPanError] = useState<string | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Move focus into the dialog on open and restore focus to the trigger when dismissed
  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (dialog) {
      const initialFocus = getFocusableElements(dialog)[0] ?? dialog;
      initialFocus.focus();
    }
    return () => {
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  // Close on Escape and trap Tab navigation inside the dialog
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isLoading) {
        e.preventDefault();
        onClose();
        return;
      }

      if (e.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;

      const focusables = getFocusableElements(dialog);
      if (focusables.length === 0) {
        e.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (e.shiftKey) {
        if (!active || !dialog.contains(active) || active === first) {
          e.preventDefault();
          last.focus();
        }
      } else if (!active || !dialog.contains(active) || active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isLoading, onClose]);

  // Issue a fresh one-time HttpOnly nonce whenever the modal opens or user retries
  useEffect(() => {
    const controller = new AbortController();
    const slot =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

    fetch(`/api/auth/google/nonce?slot=${encodeURIComponent(slot)}`, {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((json) => {
        if (controller.signal.aborted) return;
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
          setNonceState({ status: 'unconfigured', nonce: null, nonceSlot: null, clientId: null, error: null });
          return;
        }
        if (!json?.nonce) {
          setNonceState({
            status: 'error',
            nonce: null,
            nonceSlot: null,
            clientId: null,
            error: 'Server did not issue a Google sign-in nonce. Please retry.',
          });
          return;
        }
        setNonceState({
          status: 'ready',
          nonce: json.nonce,
          nonceSlot: typeof json?.nonceSlot === 'string' ? json.nonceSlot : slot,
          clientId,
          error: null,
        });
      })
      .catch((err) => {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        setNonceState({
          status: 'error',
          nonce: null,
          nonceSlot: null,
          clientId: null,
          error: 'Could not initialize Google sign-in session. Please try again.',
        });
      });
    return () => {
      controller.abort();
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
      script?.remove();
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
  }, [nonceState.status, gsiRetryTick]);

  const needsFreshNonce = nonceConsumed || Boolean(error);
  const isHostHidden = isLoading || (!isGsiLoaded && Boolean(gsiError)) || needsFreshNonce;

  // Initialize GIS and render the official Google button
  useEffect(() => {
    if (
      nonceState.status !== 'ready' ||
      !nonceState.clientId ||
      !nonceState.nonce ||
      !isGsiLoaded ||
      isLoading ||
      needsFreshNonce ||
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
            setNonceConsumed(true);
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
          try {
            await onSelectRef.current({
              credential: response.credential,
              investorCategory: investorCategoryRef.current,
              primaryPan: cleanPan || undefined,
              nonceSlot: nonceSlotRef.current ?? undefined,
            });
          } finally {
            if (isMountedRef.current) {
              setNonceConsumed(true);
            }
          }
        },
      });

      if (googleBtnContainerRef.current) {
        const container = googleBtnContainerRef.current;
        container.innerHTML = '';
        const hostWidth = container.clientWidth || container.parentElement?.clientWidth || 340;
        const buttonWidth = hostWidth > 0 ? Math.min(340, Math.floor(hostWidth)) : 340;
        window.google.accounts.id.renderButton(container, {
          type: 'standard',
          theme: 'filled_black',
          size: 'large',
          text: mode === 'signup' ? 'signup_with' : 'signin_with',
          shape: 'rectangular',
          logo_alignment: 'left',
          width: buttonWidth,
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
  }, [nonceState.status, nonceState.clientId, nonceState.nonce, isGsiLoaded, isLoading, needsFreshNonce, mode]);

  const handleRetry = () => {
    setGsiError(null);
    setPanError(null);
    setNonceConsumed(false);
    onRetry?.();
    setNonceState({ status: 'loading', nonce: null, nonceSlot: null, clientId: null, error: null });
    setRetryTick((tick) => tick + 1);
  };

  const handleRetryGsi = () => {
    setGsiError(null);
    setGsiRetryTick((tick) => tick + 1);
  };

  const trimmedPan = primaryPan.trim().toUpperCase();
  const panValid = Boolean(trimmedPan && PAN_PATTERN.test(trimmedPan));
  const displayError = panError || gsiError || nonceState.error || error;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#02040a]/85 backdrop-blur-md animate-in fade-in duration-150 focus:outline-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="google-auth-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isLoading) onClose();
      }}
    >
      <div className="relative w-full max-w-md rounded-2xl bg-[#0a101f] border border-white/[0.12] shadow-[0_28px_90px_-15px_rgba(0,0,0,0.9)] overflow-hidden text-slate-100">
        {/* Top Accent Line */}
        <div className="h-1 w-full bg-gradient-to-r from-cyan-400 via-teal-400 to-emerald-400" />

        <div className="p-6 space-y-5">
          {/* Header */}
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-white flex items-center justify-center shadow-sm p-2 shrink-0">
                <GoogleGIcon className="w-5 h-5" />
              </div>
              <div>
                <h3 id="google-auth-modal-title" className="text-base font-bold text-white tracking-tight">
                  {mode === 'signup' ? 'Register with Google' : 'Continue with Google'}
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Google OAuth 2.0
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              disabled={isLoading}
              aria-label="Close Google authorization modal"
              className="p-1.5 rounded-lg hover:bg-white/[0.08] text-slate-400 hover:text-white transition cursor-pointer disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {displayError && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span className="leading-relaxed">{displayError}</span>
            </div>
          )}

          {nonceState.status === 'loading' && (
            <div className="py-10 rounded-xl bg-[#050811] border border-white/[0.07] flex flex-col items-center justify-center gap-3 text-xs text-slate-400">
              <div className="w-5 h-5 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin" />
              <span>Preparing nonce-bound Google session...</span>
            </div>
          )}

          {nonceState.status === 'unconfigured' && (
            <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/25 space-y-2 text-xs">
              <div className="flex items-center gap-2 font-semibold text-amber-300">
                <Lock className="w-4 h-4 shrink-0" />
                <span>Google OAuth is not configured</span>
              </div>
              <p className="text-slate-300 leading-relaxed">
                Set <code className="text-cyan-300">GOOGLE_CLIENT_ID</code> and{' '}
                <code className="text-cyan-300">NEXT_PUBLIC_GOOGLE_CLIENT_ID</code> in{' '}
                <code className="text-slate-200">.env.local</code>, or use email sign-in.
              </p>
            </div>
          )}

          {nonceState.status === 'error' && (
            <div className="flex justify-center py-4 rounded-xl bg-[#050811] border border-white/[0.07]">
              <button
                type="button"
                onClick={handleRetry}
                className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white flex items-center gap-2 transition cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Google Initialization</span>
              </button>
            </div>
          )}

          {nonceState.status === 'ready' && (
            <div className="space-y-4">
              {mode === 'signup' && (
                <div className="p-4 rounded-xl bg-[#050811] border border-white/[0.08] space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Investor Profile Setup
                    </span>
                    <span className="text-[10px] text-slate-500">Saved to PostgreSQL</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="google-modal-category" className="block text-[11px] font-medium text-slate-300 mb-1">
                        Category
                      </label>
                      <select
                        id="google-modal-category"
                        value={investorCategory}
                        onChange={(e) => setInvestorCategory(e.target.value as InvestorCategory)}
                        disabled={isLoading}
                        className="w-full px-3 py-2 bg-[#0a101f] border border-white/10 rounded-lg text-xs text-white focus:outline-none focus:border-cyan-400 cursor-pointer"
                      >
                        <option value="Retail">Retail (≤ ₹2L)</option>
                        <option value="sNII">sNII (₹2L – 10L)</option>
                        <option value="bNII">bNII (&gt; ₹10L)</option>
                        <option value="Institutional">Institutional (QIB)</option>
                      </select>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label htmlFor="google-modal-pan" className="text-[11px] font-medium text-slate-300">
                          Primary PAN <span className="text-slate-500">(Optional)</span>
                        </label>
                        {panValid && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
                      </div>
                      <div className="relative">
                        <CreditCard className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          id="google-modal-pan"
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
                          className="w-full pl-8 pr-2.5 py-2 bg-[#0a101f] border border-white/10 rounded-lg text-xs text-white font-mono uppercase placeholder-slate-500 focus:outline-none focus:border-cyan-400"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div className="rounded-xl bg-[#050811] border border-white/[0.08] p-4 flex flex-col items-center justify-center min-h-[76px]">
                {isLoading && (
                  <div className="flex items-center gap-2.5 text-xs text-cyan-300 py-1.5" role="status" aria-live="polite">
                    <div className="w-4 h-4 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin" />
                    <span>Verifying Google token &amp; saving session...</span>
                  </div>
                )}
                {!isLoading && !isGsiLoaded && gsiError ? (
                  <button
                    type="button"
                    onClick={handleRetryGsi}
                    className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white flex items-center gap-2 transition cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry Google Sign-In</span>
                  </button>
                ) : !isLoading && needsFreshNonce ? (
                  <button
                    type="button"
                    onClick={handleRetry}
                    className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white flex items-center gap-2 transition cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Restart Google Sign-In</span>
                  </button>
                ) : null}
                <div
                  ref={googleBtnContainerRef}
                  hidden={isHostHidden || undefined}
                  aria-hidden={isHostHidden || undefined}
                  inert={isHostHidden || undefined}
                  className={
                    isHostHidden
                      ? 'hidden'
                      : 'w-full max-w-[340px] min-h-[44px] flex items-center justify-center'
                  }
                />
                {!isGsiLoaded && !gsiError && !needsFreshNonce && !isLoading && (
                  <span className="text-[11px] text-slate-400 mt-2">Loading Google Sign-In button...</span>
                )}
              </div>
            </div>
          )}

          {/* Security Footer */}
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <Shield className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Verified Google ID token · HttpOnly session</span>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={onClose}
              disabled={isLoading}
              className="px-4 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-slate-300 hover:text-white font-medium text-xs transition cursor-pointer disabled:opacity-50"
            >
              {nonceState.status === 'unconfigured' ? 'Use Email & Password' : 'Cancel'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export const GoogleAuthModal: React.FC<GoogleAuthModalProps> = (props) => {
  if (!props.isOpen) return null;
  return <GoogleAuthModalInner {...props} />;
};
