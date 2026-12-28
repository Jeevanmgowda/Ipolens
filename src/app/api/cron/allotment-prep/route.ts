import { NextResponse } from 'next/server';
import { requestLogger } from '@/lib/logger.util';
import { isCronRequest } from '@/lib/security/cronAuth';
import { deleteExpiredSessions } from '@/lib/security/session';
import { deleteExpiredChallenges } from '@/services/twoFactorStore';
import { runDailyAllotmentPrep } from '@/lib/services/allotment/engine/jobs';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Scheduled daily (scheduled-jobs.yml): registrar company-id pre-resolution and listing-day P&L refresh, expired sign-in clean-up. */
export async function GET(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ success: false, error: 'A valid CRON_SECRET is required.' }, { status: 401 });
  }
  try {
    // Housekeeping is independent of the registrar work: a failure in one must not skip the other.
    await Promise.all([deleteExpiredSessions(), deleteExpiredChallenges()]).catch((err) =>
      requestLogger(request, 'session housekeeping').error('Could not delete expired sign-ins', { err })
    );
    const result = await runDailyAllotmentPrep();
    return NextResponse.json({ success: true, data: result });
  } catch (err) {
    requestLogger(request, 'daily allotment prep failed').error('Request failed', { err });
    return NextResponse.json({ success: false, error: 'Daily allotment prep failed.' }, { status: 500 });
  }
}
