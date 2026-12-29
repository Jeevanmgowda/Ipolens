import { isFeatureEnabled } from '@/lib/featureFlags';
import { logger } from '@/lib/logger.util';
import { NextResponse } from 'next/server';
import { afterResponse } from '@/lib/server/afterResponse';
import { createHash, timingSafeEqual } from 'crypto';
import fs from 'fs';
import path from 'path';
import { getAuthenticatedUser } from '@/lib/security/session';
import { isAdmin } from '@/lib/security/guards';
import { DatabaseUnavailableError, isDatabaseConfigured } from '@/db';
import { IpoRepository } from '@/lib/repositories/ipo.repository';
import { runIpoIngestion } from '@/lib/ingestion/ipo-ingestion.service';
import { runBackfill } from '@/lib/ingestion/backfill';
import { importSnapshot, type SnapshotFile } from '@/lib/ingestion/json-import';
import { recordSyncRun, readSyncHealth } from '@/lib/ingestion/sync-health';
import { refreshListedQuotes } from '@/lib/ingestion/quotes';
import { clearSupabaseIpoCache } from '@/services/supabaseIpoProvider';
import { adoptRenamedDocuments, analyseIpo, analysesStartedToday, pendingCandidates, runAutoAnalyses } from '@/lib/services/drhp/pipeline';
import { env as drhpEnv } from '@/lib/services/drhp/config';

/**
 * IPO data sync into Supabase.
 *
 * GET  — public status: counts per lifecycle stage straight from the database and the last run.
 *        With the CRON_SECRET bearer (Vercel Cron) it runs a live sync instead.
 * POST — CRON_SECRET bearer or a signed-in admin. Body `{ mode }`:
 *   "live"        (default) InvestorGain live report + details, cross-checked with BSE
 *   "backfill"    one bounded batch of the 12-month backfill; pass `fromId` = previous `nextId`
 *   "import-json" one-time import of the data/ipos.json snapshot
 */

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const SNAPSHOT_FILE = path.resolve(process.cwd(), 'data', 'ipos.json');

/** Constant-time check of `Authorization: Bearer <CRON_SECRET>`; hashing hides the secret's length. */
function bearerMatches(header: string, secret: string | undefined): boolean {
  if (!secret) return false;
  const given = createHash('sha256').update(header).digest();
  const expected = createHash('sha256').update(`Bearer ${secret}`).digest();
  return timingSafeEqual(given, expected);
}

const intIn = (v: unknown, min: number, max: number): number | undefined => {
  const n = Number(v);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : undefined;
};

export async function GET(req: Request) {
  // Vercel Cron calls GET with `Authorization: Bearer $CRON_SECRET`: run the live sync.
  if (bearerMatches(req.headers.get('authorization') || '', process.env.CRON_SECRET)) {
    return POST(
      new Request(req.url, {
        method: 'POST',
        headers: { authorization: req.headers.get('authorization') || '', 'content-type': 'application/json' },
        // Vercel Cron: `/api/scraper/sync?mode=drhp` runs the DRHP analyst queue; otherwise a live sync.
        body: JSON.stringify({ mode: new URL(req.url).searchParams.get('mode') === 'drhp' ? 'drhp' : 'live' }),
      })
    );
  }
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ exists: false, error: 'Database is not configured (DATABASE_URL).' }, { status: 503 });
  }
  try {
    const counts = await IpoRepository.countBy();
    const totalCount = Object.values(counts).reduce((a, b) => a + b, 0);
    const health = await readSyncHealth();
    return NextResponse.json({
      exists: totalCount > 0,
      store: 'supabase',
      totalCount,
      summary: { open: counts.Open, upcoming: counts.Upcoming, closed: counts.Closed, listed: counts.Listed },
      lastRun: health.lastRun,
      lastSuccessAt: health.lastSuccessAt,
      generatedAt: health.lastSuccessAt,
      ageMinutes: health.lastSuccessAt
        ? Math.round((Date.now() - new Date(health.lastSuccessAt).getTime()) / 60000)
        : null,
      sources: ['InvestorGain (GMP, subscription, issue details)', 'BSE India (official public issues)'],
    });
  } catch (error) {
    const unavailable = error instanceof DatabaseUnavailableError;
    return NextResponse.json(
      { exists: false, error: unavailable ? 'Database is not reachable.' : 'Failed to read sync status.' },
      { status: unavailable ? 503 : 500 }
    );
  }
}

export async function POST(req: Request) {
  const isCron = bearerMatches(req.headers.get('authorization') || '', process.env.CRON_SECRET);
  if (!isCron) {
    const user = await getAuthenticatedUser(req);
    if (!isAdmin(user)) {
      return NextResponse.json(
        { success: false, error: 'Access denied: an admin session or a valid CRON_SECRET is required.' },
        { status: 403 }
      );
    }
  }

  if (!isDatabaseConfigured()) {
    return NextResponse.json({ success: false, error: 'Database is not configured (DATABASE_URL).' }, { status: 503 });
  }

  const rawBody = await req.json().catch(() => ({}));
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return NextResponse.json({ success: false, error: 'Request body must be a JSON object.' }, { status: 400 });
  }
  const body = rawBody as Record<string, unknown>;
  const mode = typeof body.mode === 'string' ? body.mode : 'live';
  const startedAt = new Date().toISOString();
  const routeDeadlineMs = Date.now() + 295_000;

  try {
    if (mode === 'live') {
      const ingestion = await runIpoIngestion();
      // The exchange may just have assigned a ticker: keep finished prospectus analyses with the IPO.
      const renamedDocuments = await adoptRenamedDocuments().catch((err) => {
        logger.warn('Could not move renamed DRHP documents', { route: '/api/scraper/sync', err });
        return [];
      });
      const quotes = await refreshListedQuotes({ deadlineMs: routeDeadlineMs }).catch((err) => ({
        error: (err as Error).message,
      }));
      const report = { ...ingestion, renamedDocuments, quotes };
      const ok = ingestion.upserted > 0 || ingestion.errors.length === 0;
      await recordSyncRun({ mode, startedAt, ok, summary: report });
      clearSupabaseIpoCache();
      return NextResponse.json({ success: ok, mode, report }, { status: ok ? 200 : 502 });
    }

    if (mode === 'backfill') {
      const report = await runBackfill({
        fromId: intIn(body.fromId, 1, 10_000_000),
        maxRequests: intIn(body.maxRequests, 1, 120),
        months: intIn(body.months, 1, 24),
      });
      await recordSyncRun({ mode, startedAt, ok: true, summary: report });
      clearSupabaseIpoCache();
      return NextResponse.json({ success: true, mode, report });
    }

    if (mode === 'drhp') {
      if (!isFeatureEnabled('ai_analysis')) {
        return NextResponse.json({ success: true, mode, report: { skipped: 'The ai_analysis feature flag is off.' } });
      }
      // DRHP analyst for every IPO. A large RHP takes several minutes, so the analysis runs after
      // the response (within maxDuration); results appear via GET /api/ipos/[symbol]/drhp.
      if (Array.isArray(body.reanalyse)) {
        // Re-run chosen IPOs (e.g. after switching to a stronger model), within the on-demand allowance.
        const symbols = [
          ...new Set(
            body.reanalyse
              .filter((s): s is string => typeof s === 'string')
              .map((s) => s.trim().toUpperCase())
              .filter((s) => /^[A-Z0-9&_.-]{1,30}$/.test(s))
          ),
        ].slice(0, 10);
        const analysedToday = await analysesStartedToday();
        const dailyLimit = drhpEnv().DRHP_ONDEMAND_DAILY_LIMIT;
        const allowance = Math.max(0, dailyLimit - analysedToday);
        const reanalysing = symbols.slice(0, allowance);
        afterResponse(async () => {
          const results: Record<string, string> = {};
          for (const sym of reanalysing) {
            results[sym] = await analyseIpo(sym, { force: true })
              .then((r) => r.state)
              .catch((err) => `error: ${(err as Error).message}`);
          }
          await recordSyncRun({ mode: 'drhp-reanalyse', startedAt, ok: true, summary: results }).catch(() => {});
          clearSupabaseIpoCache();
        });
        return NextResponse.json({
          success: true,
          mode,
          report: { reanalysing, skipped: symbols.slice(reanalysing.length), analysedToday, dailyLimit },
        });
      }
      const max = intIn(body.max, 1, 5) ?? 1;
      const [queue, analysedToday] = await Promise.all([pendingCandidates(), analysesStartedToday()]);
      const dailyLimit = drhpEnv().DRHP_AUTO_DAILY_LIMIT;
      const willRun = analysedToday < dailyLimit ? queue.slice(0, Math.min(max, dailyLimit - analysedToday)).map((r) => r.symbol) : [];
      afterResponse(async () => {
        const report = await runAutoAnalyses({ max }).catch((err) => ({ error: (err as Error).message }));
        await recordSyncRun({ mode, startedAt, ok: !('error' in report), summary: report }).catch(() => {});
        clearSupabaseIpoCache();
      });
      return NextResponse.json({
        success: true,
        mode,
        report: { pending: queue.length, analysedToday, dailyLimit, started: willRun, next: queue.slice(0, 5).map((r) => r.symbol) },
      });
    }

    if (mode === 'import-json') {
      if (!fs.existsSync(SNAPSHOT_FILE)) {
        return NextResponse.json({ success: false, error: 'data/ipos.json not found.' }, { status: 404 });
      }
      const file = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf-8')) as SnapshotFile;
      const report = await importSnapshot(file);
      await recordSyncRun({ mode, startedAt, ok: report.errors.length === 0, summary: report });
      clearSupabaseIpoCache();
      return NextResponse.json({ success: true, mode, report });
    }

    return NextResponse.json(
      { success: false, error: 'mode must be one of "live", "backfill", "import-json", "drhp".' },
      { status: 400 }
    );
  } catch (error) {
    const unavailable = error instanceof DatabaseUnavailableError;
    logger.error('Sync failed', { route: '/api/scraper/sync', mode, err: error });
    await recordSyncRun({ mode, startedAt, ok: false, summary: { error: (error as Error)?.message } }).catch(() => {});
    return NextResponse.json(
      { success: false, error: unavailable ? 'Database is not reachable.' : 'Sync failed. See server logs.' },
      { status: unavailable ? 503 : 500 }
    );
  }
}
