import { NextResponse } from 'next/server';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { applyRateLimitHeaders, checkRateLimitDistributed } from '@/lib/security/rateLimiter';
import { isFeatureEnabled } from '@/lib/featureFlags';
import type { User } from '@/types/auth';

/** Signed-in user only, no quota charged. Pair with consumeAiQuota before the paid call. */
export async function requireAiUser(request: Request): Promise<{ user: User } | { response: Response }> {
  const user = await getAuthenticatedUser(request);
  if (!user) return { response: unauthorizedResponse() };
  return { user };
}

/**
 * Charges one call against the user's hourly AI quota. Returns a ready-to-return 429
 * response when the quota is used up, or null when the call may proceed. The ai_analysis flag
 * stops every user-triggered AI call here (503, no quota charged).
 */
export async function consumeAiQuota(user: User): Promise<Response | null> {
  if (!isFeatureEnabled('ai_analysis', user.id)) {
    return NextResponse.json(
      { success: false, error: 'AI analysis is switched off for now. Please try again later.' },
      { status: 503 }
    );
  }
  const quota = await checkRateLimitDistributed(`user:${user.id}`, 'ai');
  if (quota.allowed) return null;
  const response = NextResponse.json(
    { success: false, error: `AI analysis limit reached. Please try again in ${Math.ceil(quota.resetSeconds / 60)} minutes.` },
    { status: 429 }
  );
  applyRateLimitHeaders(response.headers, quota);
  return response;
}

/**
 * Gate for routes that call a paid AI model or write to the DRHP index
 * (docs/security/AUDIT_2026-11-27.md, H3/H6): a signed-in user plus a per-user
 * hourly quota. Returns the user, or a ready-to-return 401/429 response.
 */
export async function requireAiAccess(request: Request): Promise<{ user: User } | { response: Response }> {
  const access = await requireAiUser(request);
  if ('response' in access) return access;
  const limited = await consumeAiQuota(access.user);
  return limited ? { response: limited } : access;
}
