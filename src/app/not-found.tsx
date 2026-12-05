import type { Metadata } from 'next';
import Link from 'next/link';
import { Navbar } from '@/components/Navbar';

export const metadata: Metadata = {
  title: 'Page not found',
  robots: { index: false },
};

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col bg-canvas text-slate-100">
      <Navbar />
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center px-4 py-16 text-center">
        <p className="font-mono text-sm text-cyan-400">404</p>
        <h1 className="mt-2 text-2xl font-semibold text-white">This page doesn&rsquo;t exist</h1>
        <p className="mt-3 text-sm text-slate-400">The link may be broken or the page may have moved.</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/" className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-black hover:bg-cyan-400">
            Go to IPO Radar
          </Link>
          <Link href="/contact" className="rounded-lg border border-white/10 px-4 py-2 text-sm text-slate-200 hover:bg-white/5">
            Contact
          </Link>
        </div>
      </main>
    </div>
  );
}
