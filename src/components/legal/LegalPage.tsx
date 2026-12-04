import React from 'react';
import Link from 'next/link';
import { Navbar } from '@/components/Navbar';
import { LEGAL_LAST_UPDATED } from '@/lib/site';

interface LegalPageProps {
  title: string;
  intro?: React.ReactNode;
  children: React.ReactNode;
  /** Show the "draft pending legal review" notice (default true). */
  draft?: boolean;
}

/** Shared shell for the legal and information pages. */
export function LegalPage({ title, intro, children, draft = true }: LegalPageProps) {
  return (
    <div className="flex min-h-screen flex-col bg-canvas text-slate-100">
      <Navbar />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 sm:px-6">
        <nav aria-label="Breadcrumb" className="mb-4 text-xs text-slate-500">
          <Link href="/" className="hover:text-slate-300">
            Home
          </Link>{' '}
          / <span className="text-slate-400">{title}</span>
        </nav>
        <h1 className="text-2xl font-semibold text-white sm:text-3xl">{title}</h1>
        <p className="mt-2 text-xs text-slate-500">Last updated: {LEGAL_LAST_UPDATED}</p>
        {draft && (
          <p className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            Draft for review. This text has not yet been reviewed by a lawyer and may change.
          </p>
        )}
        {intro && <div className="mt-6 text-sm leading-relaxed text-slate-300">{intro}</div>}
        <div className="legal-prose mt-6 space-y-6 text-sm leading-relaxed text-slate-300">{children}</div>
      </main>
    </div>
  );
}

export function LegalSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-base font-semibold text-white">{title}</h2>
      {children}
    </section>
  );
}
