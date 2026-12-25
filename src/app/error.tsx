'use client';

import { useEffect } from 'react';
import { reportClientError } from '@/lib/client/reportError';
import Link from 'next/link';

/** Error boundary for route segments: keeps the root layout (and footer) visible. */
export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[UI] Unhandled route error:', error);
    reportClientError(error, error.digest);
  }, [error]);

  return (
    <main className="mx-auto flex min-h-[60vh] w-full max-w-xl flex-col items-center justify-center px-4 py-16 text-center text-slate-100">
      <h1 className="text-2xl font-semibold text-white">Something went wrong</h1>
      <p className="mt-3 text-sm text-slate-400">
        This part of the page failed to load. Try again, or go back to the IPO radar.
      </p>
      {error.digest && <p className="mt-2 font-mono text-xs text-slate-600">Reference: {error.digest}</p>}
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <button
          type="button"
          onClick={reset}
          className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-black hover:bg-cyan-400"
        >
          Try again
        </button>
        <Link href="/" className="rounded-lg border border-white/10 px-4 py-2 text-sm text-slate-200 hover:bg-white/5">
          Go to IPO Radar
        </Link>
      </div>
    </main>
  );
}
