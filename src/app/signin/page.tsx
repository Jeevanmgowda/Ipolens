'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { CONTACT_EMAIL } from '@/lib/site';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { GoogleAuthPayload } from '@/types/auth';
import { AuthShell } from '@/components/auth/AuthShell';
import { GoogleAuthModal } from '@/components/auth/GoogleAuthModal';
import { TwoFactorStep } from '@/components/auth/TwoFactorStep';
import { GoogleGIcon } from '@/components/auth/GoogleGIcon';
import {
  Lock,
  Mail,
  Eye,
  EyeOff,
  ArrowRight,
  AlertCircle,
  CheckCircle2,
  X,
} from 'lucide-react';

export default function SignInPage() {
  const router = useRouter();
  const { signIn, signInWithGoogle, isAuthenticated, user } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [isGoogleModalOpen, setIsGoogleModalOpen] = useState(false);
  const [showForgotModal, setShowForgotModal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [googleError, setGoogleError] = useState<string | null>(null);

  const [needsCode, setNeedsCode] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // After "Forgot PIN?", go straight to Settings > App lock to set a new PIN.
  const [afterSignIn, setAfterSignIn] = useState('/');
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    // From Google on the sign-up page, for an existing account that also needs a code.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the browser-only URL once after mount
    if (params.get('step') === 'code') setNeedsCode(true);
    // Sent here by the app lock after too many wrong PINs, or from "Forgot PIN?".
    if (params.get('locked') === '1') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the browser-only URL once after mount
      setNotice('You were signed out after too many wrong app-lock PINs. Sign in again to continue.');
    } else if (params.get('resetpin') === '1') {
      setNotice('Sign in with Google or your password. You can then set a new app-lock PIN without the old one.');
      setAfterSignIn('/settings#security');
    } else {
      // Sent here on a first visit (or from an admin page): return to the page they asked for.
      const back = params.get('redirect');
      if (back && back.startsWith('/') && !back.startsWith('//') && !back.startsWith('/\\')) {
        setAfterSignIn(back);
      }
    }
  }, []);

  const forgotTriggerRef = useRef<HTMLButtonElement>(null);
  const forgotDialogRef = useRef<HTMLDivElement>(null);
  const wasForgotOpenRef = useRef(false);

  useEffect(() => {
    const dialog = forgotDialogRef.current;
    if (!showForgotModal || !dialog) {
      if (wasForgotOpenRef.current) {
        wasForgotOpenRef.current = false;
        forgotTriggerRef.current?.focus();
      }
      return;
    }

    wasForgotOpenRef.current = true;
    const FOCUSABLE_SELECTOR =
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

    const getFocusables = () =>
      Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => !el.hasAttribute('disabled') && el.tabIndex !== -1
      );

    const initialFocusTarget = getFocusables()[0] ?? dialog;
    initialFocusTarget.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowForgotModal(false);
        return;
      }

      if (e.key !== 'Tab') return;

      const focusables = getFocusables();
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

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showForgotModal]);

  const handleGoogleAccountSelect = async (payload: GoogleAuthPayload) => {
    setGoogleLoading(true);
    setGoogleError(null);
    try {
      const res = await signInWithGoogle(payload);
      if (res.twoFactorRequired) {
        setIsGoogleModalOpen(false);
        setNeedsCode(true);
      } else if (res.success) {
        setIsGoogleModalOpen(false);
        router.push(afterSignIn);
      } else {
        setGoogleError(res.error || 'Google sign-in failed.');
      }
    } catch (err: unknown) {
      setGoogleError(err instanceof Error ? err.message : 'Google authorization error.');
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!email.trim() || !password) {
      setError('Please enter both email and password.');
      return;
    }

    setLoading(true);
    try {
      const res = await signIn({ email, password, rememberMe });
      if (res.twoFactorRequired) {
        setPassword('');
        setNeedsCode(true);
      } else if (res.success) {
        router.push(afterSignIn);
      } else {
        setError(res.error || 'Invalid email or password.');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'An unexpected error occurred.');
    } finally {
      setLoading(false);
    }
  };

  if (needsCode) {
    return (
      <AuthShell mode="signin">
        <TwoFactorStep
          onSignedIn={() => router.push(afterSignIn)}
          onRestart={(message) => {
            setNeedsCode(false);
            setError(message ?? null);
          }}
        />
      </AuthShell>
    );
  }

  return (
    <AuthShell mode="signin">
      {/* Header */}
      <div className="space-y-1">
        <h2 className="text-xl font-semibold text-white tracking-tight">Sign in to your account</h2>
        <p className="text-xs text-slate-400">
          Sign in with Google or email.
        </p>
      </div>

      {notice && (
        <div role="status" className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 flex items-start gap-2.5 text-amber-200 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="leading-relaxed">{notice}</span>
        </div>
      )}

      {/* Already signed-in helper */}
      {isAuthenticated && user && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-emerald-300 min-w-0">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="truncate">Signed in as {user.email}</span>
          </div>
          <Link
            href="/"
            className="shrink-0 px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 font-semibold transition"
          >
            Open Radar
          </Link>
        </div>
      )}

      {/* Google OAuth Button */}
      <button
        type="button"
        onClick={() => {
          setGoogleError(null);
          setIsGoogleModalOpen(true);
        }}
        disabled={loading || googleLoading}
        className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-slate-100 text-slate-900 font-semibold text-xs transition-colors shadow-sm flex items-center justify-between cursor-pointer disabled:opacity-60 border border-slate-200"
      >
        <span className="flex items-center gap-2.5">
          <GoogleGIcon className="w-4 h-4" />
          <span>{googleLoading ? 'Connecting to Google...' : 'Continue with Google'}</span>
        </span>
        <span className="text-[11px] font-mono text-slate-600">
          OAuth 2.0
        </span>
      </button>

      {/* Divider */}
      <div className="relative flex items-center">
        <div className="flex-1 border-t border-white/[0.08]" />
        <span className="px-3 text-[11px] font-mono text-slate-500">
          or with email
        </span>
        <div className="flex-1 border-t border-white/[0.08]" />
      </div>

      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-rose-300 text-xs"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
          <span className="leading-relaxed">{error}</span>
        </div>
      )}

      {/* Email / Password Form */}
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="signin-email" className="block text-xs font-medium text-slate-300 mb-1.5">
            Email Address
          </label>
          <div className="relative">
            <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="signin-email"
              type="email"
              autoComplete="email"
              required
              placeholder="you@domain.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full pl-10 pr-3.5 py-2.5 bg-canvas border border-white/10 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400/50 transition"
            />
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label htmlFor="signin-password" className="text-xs font-medium text-slate-300">
              Password
            </label>
            <button
              ref={forgotTriggerRef}
              type="button"
              onClick={() => setShowForgotModal(true)}
              className="text-[11px] font-medium text-cyan-400 hover:text-cyan-300 transition cursor-pointer"
            >
              Forgot password?
            </button>
          </div>
          <div className="relative">
            <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="signin-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              required
              placeholder="Enter your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full pl-10 pr-10 py-2.5 bg-canvas border border-white/10 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400/50 transition"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        <label className="flex items-center gap-2.5 cursor-pointer select-none pt-0.5">
          <input
            type="checkbox"
            checked={rememberMe}
            onChange={(e) => setRememberMe(e.target.checked)}
            className="h-4 w-4 rounded bg-canvas border-white/20 text-cyan-400 focus:ring-cyan-400/40 focus:ring-offset-0 cursor-pointer"
          />
          <span className="text-xs text-slate-400">Keep me signed in for 30 days on this device</span>
        </label>

        <button
          type="submit"
          disabled={loading}
          className="w-full py-2.5 px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-semibold text-sm transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
        >
          {loading ? (
            <>
              <div className="w-4 h-4 border-2 border-slate-950 border-t-transparent rounded-full animate-spin" />
              <span>Signing in...</span>
            </>
          ) : (
            <>
              <span>Sign In</span>
              <ArrowRight className="w-4 h-4" />
            </>
          )}
        </button>
      </form>

      <p className="text-center text-xs text-slate-400 pt-2 border-t border-white/[0.07]">
        New to IPOLENS?{' '}
        <Link href="/signup" className="font-semibold text-cyan-400 hover:text-cyan-300 transition">
          Create a free account
        </Link>
      </p>

      {/* Forgot Password Dialog */}
      {showForgotModal && (
        <div
          ref={forgotDialogRef}
          tabIndex={-1}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-canvas/85 backdrop-blur-md focus:outline-none"
          role="dialog"
          aria-modal="true"
          aria-labelledby="forgot-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowForgotModal(false);
          }}
        >
          <div className="max-w-md w-full rounded-2xl bg-surface border border-white/[0.12] shadow-2xl overflow-hidden">
            <div className="p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <h3 id="forgot-title" className="text-base font-semibold text-white">
                  Password recovery
                </h3>
                <button
                  type="button"
                  onClick={() => setShowForgotModal(false)}
                  aria-label="Close recovery dialog"
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-3 text-xs text-slate-300 leading-relaxed">
                <p>Self-service email password resets are not configured on this server.</p>
                <ul className="list-disc pl-5 space-y-1.5 text-slate-400">
                  <li>If you created your account with Google, click &ldquo;Continue with Google&rdquo;.</li>
                  <li>
                    Otherwise{' '}
                    {CONTACT_EMAIL ? (
                      <a href={`mailto:${CONTACT_EMAIL}`} className="text-cyan-300 underline underline-offset-2">
                        email us at {CONTACT_EMAIL}
                      </a>
                    ) : (
                      <Link href="/contact" className="text-cyan-300 underline underline-offset-2">
                        contact support
                      </Link>
                    )}{' '}
                    from your registered address.
                  </li>
                </ul>
              </div>
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setShowForgotModal(false)}
                  className="px-4 py-2 text-xs font-semibold bg-cyan-400 hover:bg-cyan-300 text-slate-950 rounded-lg cursor-pointer transition"
                >
                  Back to Sign In
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Google Authorization Modal */}
      <GoogleAuthModal
        isOpen={isGoogleModalOpen}
        onClose={() => {
          setGoogleError(null);
          setIsGoogleModalOpen(false);
        }}
        onSelectAccount={handleGoogleAccountSelect}
        onRetry={() => setGoogleError(null)}
        isLoading={googleLoading}
        mode="signin"
        error={googleError}
      />
    </AuthShell>
  );
}
