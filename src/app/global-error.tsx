'use client';

import { useEffect } from 'react';
import { reportClientError } from '@/lib/client/reportError';

/**
 * Last-resort error boundary (replaces the root layout when it fails), so it must render
 * its own <html> and <body> and cannot rely on the app's CSS being loaded.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[UI] Unhandled global error:', error);
    reportClientError(error, error.digest);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#060913',
          color: '#e2e8f0',
          fontFamily: 'system-ui, -apple-system, Segoe UI, sans-serif',
          padding: 24,
          textAlign: 'center',
        }}
      >
        <div style={{ maxWidth: 480 }}>
          <h1 style={{ fontSize: 24, margin: '0 0 12px', color: '#fff' }}>IPOLENS is temporarily unavailable</h1>
          <p style={{ fontSize: 14, color: '#94a3b8', margin: 0 }}>Please try again in a moment.</p>
          {error.digest && <p style={{ fontSize: 12, color: '#475569', fontFamily: 'monospace' }}>Reference: {error.digest}</p>}
          <button
            type="button"
            onClick={reset}
            style={{
              marginTop: 20,
              padding: '8px 16px',
              borderRadius: 8,
              border: 0,
              background: '#06b6d4',
              color: '#000',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
