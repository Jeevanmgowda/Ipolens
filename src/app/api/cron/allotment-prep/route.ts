import { NextResponse } from 'next/server';
import { requestLogger } from '@/lib/logger.util';
import { isCronRequest } from '@/lib/security/cronAuth';
import { runDailyAllotmentPrep } from '@/lib/services/allotment/engine/jobs';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Vercel Cron (daily): registrar company-id pre-resolution and listing-day P&L refresh. */
export async function GET(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ success: false, error: 'A valid CRON_SECRET is required.' }, { status: 401 });
  }
  try {
    const result = await runDailyAllotmentPrep();
    return NextResponse.json({ success: true, data: result });
  } catch (err) {
    requestLogger(request, 'daily allotment prep failed').error('Request failed', { err });
    return NextResponse.json({ success: false, error: 'Daily allotment prep failed.' }, { status: 500 });
  }
}
