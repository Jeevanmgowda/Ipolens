import { NextResponse } from 'next/server';
import { requestLogger } from '@/lib/logger.util';
import { isCronRequest } from '@/lib/security/cronAuth';
import { runAllotmentCycle } from '@/lib/services/allotment/engine/jobs';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Vercel Cron (every 30 min, see vercel.json): allotment-out notices, then due application checks. */
export async function GET(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ success: false, error: 'A valid CRON_SECRET is required.' }, { status: 401 });
  }
  try {
    const result = await runAllotmentCycle();
    return NextResponse.json({ success: true, data: result });
  } catch (err) {
    requestLogger(request, 'allotment cycle failed').error('Request failed', { err });
    return NextResponse.json({ success: false, error: 'Allotment cycle failed.' }, { status: 500 });
  }
}
