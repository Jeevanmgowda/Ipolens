import { NextResponse } from 'next/server';
import { requestLogger } from '@/lib/logger.util';
import { z } from 'zod';
import { DatabaseUnavailableError } from '@/db';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { applyRateLimitHeaders, checkRateLimitDistributed } from '@/lib/security/rateLimiter';
import { hashPanForLookup, isRawPan } from '@/lib/security/panEncryption';
import { publicErrorMessage } from '@/lib/security/apiError';
import { getPrimaryPanHash } from '@/services/authStore';
import { DbRepositoryService } from '@/lib/services/db-repository.service';
import { IpoRepository, todayIst } from '@/lib/repositories/ipo.repository';
import { effectiveRegistrarSlug, fallbackAllotmentUrl, getRegistrar } from '@/lib/registrars';
import { allotmentPhase, canStillAlert, isAllotmentPublished, isInAllotmentWindow, type AllotmentPhase } from '@/lib/allotmentWindow';
import { listUserApplications } from '@/lib/services/allotment/engine/applications';
import { AllotmentGatewayService } from '@/lib/services/allotment/engine/gateway';
import { AllotmentNotFoundError } from '@/lib/services/allotment/engine/types';
import { notifyAllotmentOutcome } from '@/lib/services/notification.service';

export const dynamic = 'force-dynamic';

const RECENT_DAYS = 120;

export interface AllotmentIpoOption {
  symbol: string;
  companyName: string;
  series: 'EQ' | 'SME';
  closeDate: string | null;
  allotmentDate: string | null;
  listingDate: string | null;
  registrar: string;
  registrarSlug: string;
  fallbackUrl: string;
  inWindow: boolean;
  published: boolean;
  /** Where the IPO is in the allotment cycle (see allotmentPhase). */
  phase: AllotmentPhase;
  /** When the registrar's allotment link was seen open (ISO), or null. */
  linkLiveAt: string | null;
  /** False once it is too late for an allotment alert (more than two days after the allotment date). */
  canFollow: boolean;
  automaticChecks: boolean;
}

const DAY_MS = 24 * 3600 * 1000;

/**
 * GET /api/allotment/check
 * IPOs whose allotment is live (in-window first) plus recently closed or listed issues, from Supabase,
 * each with its registrar deep link. `?symbol=X` always includes that IPO. Public: no personal data.
 */
export async function GET(request?: Request) {
  const today = todayIst();
  const gateway = new AllotmentGatewayService();
  try {
    const cutoff = new Date(new Date(`${today}T00:00:00Z`).getTime() - RECENT_DAYS * DAY_MS).toISOString().slice(0, 10);
    const requested = (request ? new URL(request.url).searchParams.get('symbol') : null)?.trim().toUpperCase() || null;
    const all = await IpoRepository.listAll();
    const ipos: AllotmentIpoOption[] = all
      .filter(
        (i) =>
          i.symbol === requested || ((i.closeDate ?? i.allotmentDate ?? '') >= cutoff && (i.closeDate ?? '9999') <= today)
      )
      .map((i) => {
        const slug = effectiveRegistrarSlug(i.registrarSlug, i.registrar);
        return {
          symbol: i.symbol,
          companyName: i.companyName,
          series: i.series,
          closeDate: i.closeDate,
          allotmentDate: i.allotmentDate,
          listingDate: i.listingDate,
          registrar: getRegistrar(slug).name,
          registrarSlug: slug,
          fallbackUrl: fallbackAllotmentUrl(slug),
          inWindow: isInAllotmentWindow(i, today),
          published: isAllotmentPublished(i, today),
          phase: allotmentPhase({ ...i, linkLiveAt: i.allotmentLinkLiveAt }, today),
          linkLiveAt: i.allotmentLinkLiveAt ?? null,
          canFollow: canStillAlert(i, today),
          automaticChecks: gateway.canQuery(slug),
        };
      })
      .sort((a, b) => Number(b.inWindow) - Number(a.inWindow) || (b.allotmentDate ?? b.closeDate ?? '').localeCompare(a.allotmentDate ?? a.closeDate ?? ''));
    return NextResponse.json(
      { success: true, data: { ipos, today } },
      // Short cache so a newly opened registrar link shows up within a minute.
      { headers: { 'Cache-Control': 'public, max-age=60' } }
    );
  } catch (err) {
    if (err instanceof DatabaseUnavailableError) {
      return NextResponse.json({ success: true, data: { ipos: [], today, note: 'IPO directory unavailable.' } });
    }
    requestLogger(request ?? { headers: new Headers() }, '/api/allotment/check GET').error('Request failed', { err });
    return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
  }
}

const PanSchema = z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'PAN must look like ABCDE1234F');
const Body = z.union([
  z.object({ applicationId: z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/) }),
  z.object({ symbol: z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9&._-]+$/), pan: PanSchema }),
]);

/**
 * POST /api/allotment/check (signed-in users)
 *  { applicationId } -> verify one of the user's recorded applications (persisted once, notified once)
 *  { symbol, pan }   -> check the user's own PAN or a saved family PAN (not persisted; audit M1)
 * Returns 200 for all four statuses, including MANUAL_VERIFICATION_REQUIRED with the registrar link.
 */
export async function POST(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();

  const limit = await checkRateLimitDistributed(`allotment:${user.id}`, 'allotment');
  if (!limit.allowed) {
    const res = NextResponse.json({ success: false, error: `Too many checks. Try again in ${limit.resetSeconds}s.` }, { status: 429 });
    applyRateLimitHeaders(res.headers, limit);
    return res;
  }

  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: parsed.error.issues[0]?.message || 'Invalid request.' }, { status: 400 });
  }
  const body = parsed.data;
  const gateway = new AllotmentGatewayService();

  try {
    if ('applicationId' in body) {
      const app = (await listUserApplications(user.id)).find((a) => a.id === body.applicationId);
      if (!app) return NextResponse.json({ success: false, error: 'Application not found.' }, { status: 404 });
      const result = await gateway.verifyApplication(app.id, { userId: user.id });
      if (result.transitioned && (result.status === 'ALLOTTED' || result.status === 'NOT_ALLOTTED')) {
        await notifyAllotmentOutcome({
          applicationId: app.id,
          userId: user.id,
          outcome: result.status,
          symbol: app.ipoSymbol,
          companyName: app.companyName,
          holderName: app.holderName,
          panMasked: app.panNumber,
          sharesAllotted: result.sharesAllotted,
          refundAmount: result.refundAmount ?? 0,
        }).catch(() => undefined);
      }
      return NextResponse.json({ success: true, data: result });
    }

    // Ad-hoc check: only the caller's own PAN or a family PAN saved to their account (audit M1).
    const pan = body.pan;
    if (!isRawPan(pan)) return NextResponse.json({ success: false, error: 'PAN must look like ABCDE1234F.' }, { status: 400 });
    const ownsPan =
      (await getPrimaryPanHash(user.id)) === hashPanForLookup(pan) || (await DbRepositoryService.userOwnsFamilyPan(user.id, pan));
    if (!ownsPan) {
      return NextResponse.json(
        {
          success: false,
          error: 'You can only check allotment for your own PAN or a family PAN saved in Family PANs.',
        },
        { status: 403 }
      );
    }
    const result = await gateway.checkPan(body.symbol.toUpperCase(), pan);
    // "No record" is not shown as "not allotted": some registrars answer a failed request the same way.
    if (result.errorCode === 'NO_APPLICATION') {
      return NextResponse.json({
        success: true,
        data: {
          ...result,
          status: 'MANUAL_VERIFICATION_REQUIRED',
          message: "The registrar found no application for this PAN. If you applied, check on the registrar's site.",
        },
      });
    }
    return NextResponse.json({ success: true, data: result });
  } catch (err) {
    if (err instanceof AllotmentNotFoundError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 404 });
    }
    if (err instanceof DatabaseUnavailableError) {
      return NextResponse.json(
        { success: false, error: 'Allotment checks are temporarily unavailable. Use the registrar link instead.' },
        { status: 503 }
      );
    }
    requestLogger(request, '/api/allotment/check POST').error('Request failed', { err });
    return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
  }
}
