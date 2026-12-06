'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { InvestorCategory, GoogleAuthPayload } from '@/types/auth';
import { isValidEmail } from '@/lib/security/sanitize';
import { AuthShell } from '@/components/auth/AuthShell';
import { GoogleAuthModal } from '@/components/auth/GoogleAuthModal';
import { GoogleGIcon } from '@/components/auth/GoogleGIcon';
import { PhoneOtpForm } from '@/components/auth/PhoneOtpForm';
import { AuthMethodTabs, type AuthMethod } from '@/components/auth/AuthMethodTabs';
import {
  Lock,
  Mail,
  User as UserIcon,
  Eye,
  EyeOff,
  ArrowRight,
  CreditCard,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';

const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;

export default function SignUpPage() {
  const router = useRouter();
  const { signUp, signUpWithGoogle } = useAuth();

  const [method, setMethod] = useState<AuthMethod>('phone');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [investorCategory, setInvestorCategory] = useState<InvestorCategory>('Retail');
  const [primaryPan, setPrimaryPan] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);

  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [isGoogleModalOpen, setIsGoogleModalOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [googleError, setGoogleError] = useState<string | null>(null);

  const handleGoogleAccountSelect = async (payload: GoogleAuthPayload) => {
    setGoogleLoading(true);
    setGoogleError(null);
    try {
      const res = await signUpWithGoogle(payload);
      if (res.success) {
        setIsGoogleModalOpen(false);
        router.push('/');
      } else {
        setGoogleError(res.error || 'Google registration failed.');
      }
    } catch (err: unknown) {
      setGoogleError(err instanceof Error ? err.message : 'Google authorization error.');
    } finally {
      setGoogleLoading(false);
    }
  };

  const getPasswordStrength = (pass: string): { score: number; label: string; color: string } => {
    if (!pass) return { score: 0, label: '', color: 'bg-transparent' };
    let score = 0;
    if (pass.length >= 10) score += 1;
    if (pass.length >= 14) score += 1;
    if (/[A-Z]/.test(pass) && /[0-9]/.test(pass)) score += 1;
    if (/[^A-Za-z0-9]/.test(pass)) score += 1;

    if (score <= 1) return { score: 1, label: 'Weak', color: 'bg-rose-500' };
    if (score <= 3) return { score: 2, label: 'Good', color: 'bg-amber-400' };
    return { score: 3, label: 'Strong', color: 'bg-emerald-400' };
  };

  const strength = getPasswordStrength(password);
  const hasMinLen = password.length >= 10;
  const hasMixed = /[A-Z]/.test(password) && /[0-9]/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);
  const cleanPan = primaryPan.trim().toUpperCase();
  const panValid = Boolean(cleanPan && PAN_PATTERN.test(cleanPan));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError('Please enter your full legal name.');
      return;
    }

    if (!email.trim() || !isValidEmail(email.trim())) {
      setError('Please enter a valid email address.');
      return;
    }

    if (!password || password.length < 10) {
      setError('Password must be at least 10 characters long.');
      return;
    }

    if (cleanPan && !PAN_PATTERN.test(cleanPan)) {
      setError('Invalid PAN format. Expected 10 characters like ABCDE1234F.');
      return;
    }

    if (!termsAccepted) {
      setError('Please accept the Terms of Use and Privacy Policy to continue.');
      return;
    }

    setLoading(true);
    try {
      const res = await signUp({
        name: name.trim(),
        email: email.trim(),
        password,
        investorCategory,
        primaryPan: cleanPan || undefined,
        termsAccepted,
      });

      if (res.success) {
        router.push('/');
      } else {
        setError(res.error || 'Failed to create account.');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'An unexpected error occurred.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell mode="signup">
      {/* Header */}
      <div className="space-y-1">
        <h2 className="text-xl font-semibold text-white tracking-tight">Create your free account</h2>
        <p className="text-xs text-slate-400">
          Register with your mobile number, Google or email.
        </p>
      </div>

      {/* Google Sign-Up CTA */}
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
          <span>{googleLoading ? 'Connecting to Google...' : 'Sign up with Google'}</span>
        </span>
        <span className="text-[11px] font-mono text-slate-500">
          OAuth 2.0
        </span>
      </button>

      {/* Divider */}
      <div className="relative flex items-center">
        <div className="flex-1 border-t border-white/[0.08]" />
        <span className="px-3 text-[11px] font-mono text-slate-500">
          or
        </span>
        <div className="flex-1 border-t border-white/[0.08]" />
      </div>

      <AuthMethodTabs
        value={method}
        onChange={(m) => {
          setMethod(m);
          setError(null);
        }}
      />

      {method === 'phone' && <PhoneOtpForm onSuccess={() => router.push('/')} />}

      {/* Error Alert */}
      {method === 'email' && error && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-rose-300 text-xs"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
          <span className="leading-relaxed">{error}</span>
        </div>
      )}

      {/* Registration Form */}
      {method === 'email' && (
      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div>
          <label htmlFor="signup-name" className="block text-xs font-medium text-slate-300 mb-1.5">
            Full Name
          </label>
          <div className="relative">
            <UserIcon className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="signup-name"
              type="text"
              autoComplete="name"
              required
              placeholder="Your legal name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full pl-10 pr-3.5 py-2.5 bg-canvas border border-white/10 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400 focus:ring-1 focus:ring-emerald-400/50 transition"
            />
          </div>
        </div>

        <div>
          <label htmlFor="signup-email" className="block text-xs font-medium text-slate-300 mb-1.5">
            Email Address
          </label>
          <div className="relative">
            <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="signup-email"
              type="email"
              autoComplete="email"
              required
              placeholder="you@domain.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full pl-10 pr-3.5 py-2.5 bg-canvas border border-white/10 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400 focus:ring-1 focus:ring-emerald-400/50 transition"
            />
          </div>
        </div>

        <div>
          <label htmlFor="signup-password" className="block text-xs font-medium text-slate-300 mb-1.5">
            Password
          </label>
          <div className="relative">
            <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="signup-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              placeholder="Minimum 10 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full pl-10 pr-10 py-2.5 bg-canvas border border-white/10 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400 focus:ring-1 focus:ring-emerald-400/50 transition"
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

          {/* Password strength & policy pills */}
          {password && (
            <div className="mt-2 space-y-1.5">
              <div className="flex items-center gap-2">
                <div className="flex-1 h-1.5 bg-slate-800 rounded-full overflow-hidden flex gap-1">
                  <div
                    className={`h-full transition-colors duration-300 ${
                      strength.score >= 1 ? strength.color : 'bg-transparent'
                    }`}
                    style={{ width: '33%' }}
                  />
                  <div
                    className={`h-full transition-colors duration-300 ${
                      strength.score >= 2 ? strength.color : 'bg-transparent'
                    }`}
                    style={{ width: '33%' }}
                  />
                  <div
                    className={`h-full transition-colors duration-300 ${
                      strength.score >= 3 ? strength.color : 'bg-transparent'
                    }`}
                    style={{ width: '34%' }}
                  />
                </div>
                <span className="text-[11px] font-mono text-slate-400">{strength.label}</span>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                <span
                  className={`px-2 py-0.5 rounded-md border ${
                    hasMinLen
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-white/[0.03] border-white/[0.08] text-slate-400'
                  }`}
                >
                  10+ chars
                </span>
                <span
                  className={`px-2 py-0.5 rounded-md border ${
                    hasMixed
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-white/[0.03] border-white/[0.08] text-slate-400'
                  }`}
                >
                  Upper + number
                </span>
                <span
                  className={`px-2 py-0.5 rounded-md border ${
                    hasSymbol
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-white/[0.03] border-white/[0.08] text-slate-400'
                  }`}
                >
                  Symbol
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-0.5">
          <div>
            <label htmlFor="signup-category" className="block text-xs font-medium text-slate-300 mb-1.5">
              Investor Category
            </label>
            <select
              id="signup-category"
              value={investorCategory}
              onChange={(e) => setInvestorCategory(e.target.value as InvestorCategory)}
              className="w-full px-3 py-2.5 bg-canvas border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:border-emerald-400 cursor-pointer"
            >
              <option value="Retail">Retail (≤ ₹2 Lakh)</option>
              <option value="sNII">sNII (₹2 – 10 Lakh)</option>
              <option value="bNII">bNII (&gt; ₹10 Lakh)</option>
              <option value="Institutional">Institutional (QIB)</option>
            </select>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="signup-pan" className="text-xs font-medium text-slate-300">
                Primary PAN <span className="text-[11px] text-slate-500 font-normal">(Optional)</span>
              </label>
              {panValid && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
            </div>
            <div className="relative">
              <CreditCard className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="signup-pan"
                type="text"
                maxLength={10}
                placeholder="ABCDE1234F"
                value={primaryPan}
                onChange={(e) => setPrimaryPan(e.target.value.toUpperCase())}
                className="w-full pl-9 pr-3 py-2.5 bg-canvas border border-white/10 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400 font-mono transition"
              />
            </div>
          </div>
        </div>

        <label className="flex items-start gap-2.5 cursor-pointer select-none pt-1">
          <input
            type="checkbox"
            checked={termsAccepted}
            onChange={(e) => setTermsAccepted(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded bg-canvas border-white/20 text-emerald-400 focus:ring-emerald-400/40 focus:ring-offset-0 cursor-pointer"
          />
          <span className="text-xs text-slate-400 leading-relaxed">
            I agree to the{' '}
            <Link href="/terms" target="_blank" rel="noopener" className="text-cyan-300 underline underline-offset-2">
              Terms of Use
            </Link>
            ,{' '}
            <Link href="/privacy" target="_blank" rel="noopener" className="text-cyan-300 underline underline-offset-2">
              Privacy Policy
            </Link>
            , and{' '}
            <Link href="/disclaimer" target="_blank" rel="noopener" className="text-cyan-300 underline underline-offset-2">
              risk disclaimer
            </Link>
            .
          </span>
        </label>

        <button
          type="submit"
          disabled={loading}
          className="w-full py-2.5 px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-semibold text-sm transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
        >
          {loading ? (
            <>
              <div className="w-4 h-4 border-2 border-slate-950 border-t-transparent rounded-full animate-spin" />
              <span>Creating Account...</span>
            </>
          ) : (
            <>
              <span>Create Account</span>
              <ArrowRight className="w-4 h-4" />
            </>
          )}
        </button>
      </form>
      )}

      <p className="text-center text-xs text-slate-400 pt-2 border-t border-white/[0.07]">
        Already have an account?{' '}
        <Link href="/signin" className="font-semibold text-emerald-400 hover:text-emerald-300 transition">
          Sign in instead
        </Link>
      </p>

      <GoogleAuthModal
        isOpen={isGoogleModalOpen}
        onClose={() => {
          setGoogleError(null);
          setIsGoogleModalOpen(false);
        }}
        onSelectAccount={handleGoogleAccountSelect}
        onRetry={() => setGoogleError(null)}
        isLoading={googleLoading}
        mode="signup"
        defaultInvestorCategory={investorCategory}
        defaultPrimaryPan={primaryPan}
        error={googleError}
      />
    </AuthShell>
  );
}
