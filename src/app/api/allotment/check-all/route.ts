import { NextResponse } from 'next/server';
import { z } from 'zod';
import { DatabaseUnavailableError } from '@/db';
import { requestLogger } from '@/lib/logger.util';
import { effectiveRegistrarSlug, getRegistrar } from '@/lib/registrars';
import { IpoRepository, todayIst } from '@/lib/repositories/ipo.repository';
import { publicErrorMessage } from '@/lib/security/apiError';
import { applyRateLimitHeaders, checkRateLimitDistributed } from '@/lib/security/rateLimiter';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { AllotmentGatewayService } from '@/lib/services/allotment/engine/gateway';
import { checkAllSavedPans } from '@/lib/services/allotment/engine/jobs';
import { savedPansForResults } from '@/lib/services/allotment/engine/notes';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const Body = z.object({
  symbol: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9&._-]+$/)
    .transform((s) => s.toUpperCase()),
});

const refuse = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });

/**
 * POST /api/allotment/check-all { symbol } (signed-in users)
 * Looks up all of the user's saved PANs at the IPO's registrar now and returns their results. The PANs are
 * read server-side and returned masked.
 */
export async function POST(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();

  const limit = await checkRateLimitDistributed(`allotment-all:${user.id}`, 'allotment');
  if (!limit.allowed) {
    const res = refuse(`Too many checks. Try again in ${limit.resetSeconds}s.`, 429);
    applyRateLimitHeaders(res.headers, limit);
    return res;
  }

  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refuse('A valid IPO symbol is required.', 400);
  const { symbol } = parsed.data;

  try {
    const ipo = await IpoRepository.getBySymbol(symbol);
    if (!ipo) return refuse(`${symbol} is not in the IPO directory.`, 404);
    if (ipo.allotmentDate && todayIst() < ipo.allotmentDate) {
      return refuse(`Allotment is expected on ${ipo.allotmentDate}; results are not published yet.`, 409);
    }
    const gateway = new AllotmentGatewayService();
    const slug = effectiveRegistrarSlug(ipo.registrarSlug, ipo.registrar);
    if (!gateway.canQuery(slug)) {
      return refuse(`Results can't be fetched from ${getRegistrar(slug).name} here. Use the registrar link.`, 409);
    }
    const result = await checkAllSavedPans(user.id, symbol, { gateway });
    return NextResponse.json({ success: true, data: { ...result, savedPans: await savedPansForResults(user.id, symbol) } });
  } catch (err) {
    if (err instanceof DatabaseUnavailableError) {
      return refuse('Allotment checks are temporarily unavailable. Use the registrar link instead.', 503);
    }
    requestLogger(request, '/api/allotment/check-all POST').error('Request failed', { err });
    return refuse(publicErrorMessage(err), 500);
  }
}
