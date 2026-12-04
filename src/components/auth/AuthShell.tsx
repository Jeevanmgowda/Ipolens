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
  'Keep family PANs in one place (stored encrypted)',
  'Track applications and allotment results',
  'Read IPO documents with the DRHP analyst',
];

export const AuthShell: React.FC<AuthShellProps> = ({ mode, children }) => {
  const isSignIn = mode === 'signin';

  return (
    <div className="min-h-screen flex flex-col bg-canvas text-slate-100 selection:bg-cyan-500/30">

      {/* Top Bar */}
      <header className="border-b border-white/[0.08] bg-canvas sticky top-0 z-40">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-3 group">
            <div className="relative h-9 w-9 rounded-xl bg-slate-900/90 border border-white/10 flex items-center justify-center p-1.5 group-hover:border-white/20 transition-colors">
              <Image
                src="/logo.png"
                alt="IPOLENS"
                width={24}
                height={24}
                loading="eager"
                className="brand-logo h-6 w-6 shrink-0 object-contain"
              />
            </div>
            <span className="font-semibold text-sm tracking-[0.08em] text-white">IPOLENS</span>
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
              {isSignIn ? 'Create account' : 'Sign in'}
            </Link>
          </div>
        </div>
      </header>

      {/* Main Split Container */}
      <main className="flex-1 flex items-center justify-center px-4 py-8 sm:px-6 lg:py-12">
        <div className="max-w-5xl w-full grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
          {/* Left Panel */}
          <aside className="hidden lg:flex lg:col-span-5 flex-col space-y-6 pr-2">
            <h1 className="text-3xl font-semibold tracking-tight text-white leading-tight">
              {isSignIn ? 'Welcome back.' : 'Track IPOs for your whole family.'}
            </h1>

            <ul className="space-y-3 pt-1">
              {HIGHLIGHTS.map((text) => (
                <li key={text} className="flex items-center gap-2.5 text-sm text-slate-300">
                  <CheckCircle2 className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
                  <span>{text}</span>
                </li>
              ))}
            </ul>
          </aside>

          {/* Right Panel: Auth Card */}
          <section className="lg:col-span-7 w-full max-w-[440px] mx-auto">
            <div className="rounded-2xl border border-white/[0.1] bg-surface shadow-2xl overflow-hidden">
              <div className="p-6 sm:p-8 space-y-5">
                <nav
                  aria-label="Authentication mode"
                  className="grid grid-cols-2 p-1 rounded-xl bg-canvas border border-white/[0.08]"
                >
                  <Link
                    href="/signin"
                    aria-current={isSignIn ? 'page' : undefined}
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
                    aria-current={!isSignIn ? 'page' : undefined}
                    className={`text-center py-2 rounded-lg text-xs font-semibold transition ${
                      !isSignIn
                        ? 'bg-white/[0.1] text-white shadow-sm'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Create Account
                  </Link>
                </nav>

                {children}
              </div>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
};
