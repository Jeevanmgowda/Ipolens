import { NextResponse } from 'next/server';
import { afterResponse } from '@/lib/server/afterResponse';
import { isDatabaseConfigured } from '@/db';
import { requireAiAccess } from '@/lib/security/aiGuard';
import { apiErrorResponse } from '@/lib/security/apiError';
import { SymbolSchema } from '@/lib/security/schemas';
import { analyseIpo, analysesStartedToday, getIpoDrhpStatus } from '@/lib/services/drhp/pipeline';
import { env } from '@/lib/services/drhp/config';

/**
 * DRHP analyst for one IPO (shared, system-owned analysis of its RHP/DRHP).
 * GET  — public: status and the latest analysis (4-factor scorecard, page citations).
 * POST — signed-in users: start the analysis now if it has not been done (runs after the
 *        response; counts toward DRHP_AUTO_DAILY_LIMIT).
 */

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function symbolFrom(props: { params: Promise<{ symbol: string }> }) {
  const parsed = SymbolSchema.safeParse((await props.params).symbol);
  return parsed.success ? parsed.data.toUpperCase() : null;
}

export async function GET(_req: Request, props: { params: Promise<{ symbol: string }> }) {
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ success: false, error: 'Database is not configured.' }, { status: 503 });
  }
  const symbol = await symbolFrom(props);
  if (!symbol) return NextResponse.json({ success: false, error: 'Invalid symbol.' }, { status: 400 });
  try {
    const status = await getIpoDrhpStatus(symbol);
    return NextResponse.json({ success: true, data: status });
  } catch (err) {
    return apiErrorResponse(err, '/api/ipos/[symbol]/drhp');
  }
}

export async function POST(req: Request, props: { params: Promise<{ symbol: string }> }) {
  const access = await requireAiAccess(req);
  if ('response' in access) return access.response;
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ success: false, error: 'Database is not configured.' }, { status: 503 });
  }
  const symbol = await symbolFrom(props);
  if (!symbol) return NextResponse.json({ success: false, error: 'Invalid symbol.' }, { status: 400 });
  try {
    const status = await getIpoDrhpStatus(symbol);
    if (status.state === 'READY' || status.state === 'PROCESSING' || status.state === 'NO_DOCUMENT') {
      return NextResponse.json({ success: true, data: status });
    }
    const limit = env().DRHP_AUTO_DAILY_LIMIT;
    if ((await analysesStartedToday()) >= limit) {
      return NextResponse.json(
        { success: false, error: `Today's limit of ${limit} DRHP analyses is reached. It will run automatically tomorrow.` },
        { status: 429 }
      );
    }
    afterResponse(async () => {
      await analyseIpo(symbol).catch((err) => console.warn('[drhp] analysis failed', symbol, (err as Error).message));
    });
    return NextResponse.json({ success: true, data: { ...status, state: 'PROCESSING' } }, { status: 202 });
  } catch (err) {
    return apiErrorResponse(err, '/api/ipos/[symbol]/drhp');
  }
}
