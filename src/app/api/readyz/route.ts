import { NextResponse } from 'next/server';
import { checkReadiness, liveReadinessDeps } from '@/lib/health';
import { requestLogger } from '@/lib/logger.util';

export const dynamic = 'force-dynamic';

/**
 * GET /api/readyz: readiness. Pings Postgres (required) and Redis (optional, in-memory fallback).
 * 200 when the database answers (status "ok" or "degraded"), 503 when it does not.
 * Reports states and latencies only.
 */
export async function GET(request: Request) {
  const result = await checkReadiness(liveReadinessDeps());
  if (!result.ready) requestLogger(request, '/api/readyz').warn('Not ready', { checks: result.checks });
  return NextResponse.json(
    { status: result.status, checks: result.checks, timestamp: new Date().toISOString() },
    { status: result.ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
  );
}
