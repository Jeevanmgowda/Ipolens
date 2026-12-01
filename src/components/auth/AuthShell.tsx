'use client';

import React from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { ArrowLeft, CheckCircle2 } from 'lucide-react';

interface AuthShellProps {
  mode: 'signin' | 'signup';
  children: React.ReactNode;
}

const HIGHLIGHTS = [
  'Encrypted family PAN vault',
  'Google OAuth & HttpOnly sessions',
  'Live IPO, allotment & DRHP tools',
];

export const AuthShell: React.FC<AuthShellProps> = ({ mode, children }) => {
  const isSignIn = mode === 'signin';

  return (
    <div className="min-h-screen flex flex-col bg-[#050811] text-slate-100 selection:bg-cyan-500/30">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 -z-10 bg-[linear-gradient(to_right,rgba(148,163,184,0.035)_1px,transparent_1px),linear-gradient(to_bottom,rgba(148,163,184,0.035)_1px,transparent_1px)] bg-[size:48px_48px]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-96 bg-[radial-gradient(ellipse_70%_60%_at_50%_0%,rgba(6,182,212,0.12),transparent_70%)]"
      />

      {/* Top Bar */}
      <header className="border-b border-white/[0.08] bg-[#060a14]/85 backdrop-blur-md sticky top-0 z-40">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-3 group">
            <div className="relative h-9 w-9 rounded-xl bg-slate-900/90 border border-white/10 flex items-center justify-center p-1.5 shadow-sm group-hover:border-cyan-500/40 transition-colors">
              <Image
                src="/logo.png"
                alt="IPOLENS"
                width={28}
                height={28}
                priority
                className="h-7 w-7 object-contain"
              />
            </div>
            <span className="font-bold text-sm tracking-[0.08em] text-white">IPOLENS</span>
          </Link>

          <div className="flex items-center gap-2.5">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white px-3 py-1.5 rounded-lg hover:bg-white/[0.05] transition"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>IPO Radar</span>
            </Link>
            <Link
              href={isSignIn ? '/signup' : '/signin'}
              className="text-xs font-semibold px-3.5 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] text-white border border-white/10 transition"
            >
              {isSignIn ? 'Create Account' : 'Sign In'}
            </Link>
          </div>
        </div>
      </header>

      {/* Main Split Container */}
      <main className="flex-1 flex items-center justify-center px-4 py-8 sm:px-6 lg:py-12">
        <div className="max-w-5xl w-full grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
          {/* Left Panel */}
          <aside className="hidden lg:flex lg:col-span-5 flex-col space-y-6 pr-2">
            <div className="space-y-3">
              <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-cyan-500/10 border border-cyan-500/20 text-[11px] font-mono uppercase tracking-wider text-cyan-300 w-fit">
                IPO Research Desk
              </span>

              <h1 className="text-3xl xl:text-4xl font-bold tracking-tight text-white leading-[1.15]">
                {isSignIn ? (
                  <>
                    Track IPOs and{' '}
                    <span className="text-cyan-300">family bids.</span>
                  </>
                ) : (
                  <>
                    One workspace for{' '}
                    <span className="text-emerald-300">every IPO.</span>
                  </>
                )}
              </h1>
            </div>

            <ul className="space-y-3 pt-1">
              {HIGHLIGHTS.map((text) => (
                <li key={text} className="flex items-center gap-2.5 text-sm text-slate-300">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{text}</span>
                </li>
              ))}
            </ul>
          </aside>

          {/* Right Panel: Auth Card */}
          <section className="lg:col-span-7 w-full max-w-[440px] mx-auto">
            <div className="rounded-2xl border border-white/[0.1] bg-[#0a101f]/95 shadow-[0_24px_80px_-20px_rgba(0,0,0,0.85)] overflow-hidden">
              <div
                className={`h-1 w-full bg-gradient-to-r ${
                  isSignIn
                    ? 'from-cyan-400 via-sky-400 to-teal-400'
                    : 'from-emerald-400 via-teal-400 to-cyan-400'
                }`}
              />

              <div className="p-6 sm:p-8 space-y-5">
                <div
                  role="tablist"
                  aria-label="Authentication mode"
                  className="grid grid-cols-2 p-1 rounded-xl bg-[#050811] border border-white/[0.08]"
                >
                  <Link
                    href="/signin"
                    role="tab"
                    aria-selected={isSignIn}
                    className={`text-center py-2 rounded-lg text-xs font-semibold transition ${
                      isSignIn
                        ? 'bg-white/[0.1] text-white shadow-sm'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Sign In
                  </Link>
                  <Link
                    href="/signup"
                    role="tab"
                    aria-selected={!isSignIn}
                    className={`text-center py-2 rounded-lg text-xs font-semibold transition ${
                      !isSignIn
                        ? 'bg-white/[0.1] text-white shadow-sm'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Create Account
                  </Link>
                </div>

                {children}
              </div>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
};
