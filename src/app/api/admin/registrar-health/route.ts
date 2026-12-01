import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/security/adminGuard';
import { isCronRequest } from '@/lib/security/cronAuth';
import { getRegistrarHealth } from '@/lib/services/allotment/engine/health';
import { isDirectQueryEnabled } from '@/lib/services/allotment/engine/gateway';

export const dynamic = 'force-dynamic';

/** Registrar health for the last N days (default 7): admin session or CRON_SECRET. */
export async function GET(request: Request) {
  if (!isCronRequest(request)) {
    const denied = await requireAdmin(request);
    if (denied) return denied;
  }
  const { searchParams } = new URL(request.url);
  const days = Math.min(30, Math.max(1, Number(searchParams.get('days')) || 7));
  const rows = await getRegistrarHealth(days);
  return NextResponse.json({ success: true, data: { days, directQueryEnabled: isDirectQueryEnabled(), registrars: rows } });
}
