import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/healthz: liveness. Answers 200 whenever the process can serve requests; it checks no
 * dependencies, so a database outage never makes a platform restart a healthy instance.
 * Use /api/readyz to decide whether to send traffic.
 */
export function GET() {
  return NextResponse.json({ status: 'ok', timestamp: new Date().toISOString() }, { headers: { 'Cache-Control': 'no-store' } });
}
