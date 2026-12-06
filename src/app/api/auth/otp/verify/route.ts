import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { applyRateLimitHeaders, checkRateLimitDistributed } from '@/lib/security/rateLimiter';
import { normalizeIndianMobile } from '@/lib/security/phone';
import { createSession, getAuthenticatedUser } from '@/lib/security/session';
import { sanitizeString } from '@/lib/security/sanitize';
import { linkPhoneToUser, signInOrRegisterWithPhone } from '@/services/authStore';
import { checkOtp, type OtpCheckResult } from '@/services/phoneOtp';
import { DatabaseUnavailableError } from '@/db';

export const dynamic = 'force-dynamic';

interface VerifyBody {
  phone?: unknown;
  code?: unknown;
  purpose?: unknown;
  name?: unknown;
  termsAccepted?: unknown;
  investorCategory?: unknown;
  rememberMe?: unknown;
}

function otpError(result: Exclude<OtpCheckResult, { ok: true }>) {
  if (result.reason === 'too_many_attempts') {
    return NextResponse.json({ success: false, error: 'Too many wrong attempts. Request a new code.' }, { status: 429 });
  }
  if (result.reason === 'expired') {
    return NextResponse.json({ success: false, error: 'This code has expired or was already used. Request a new one.' }, { status: 400 });
  }
  const left = result.attemptsLeft;
  return NextResponse.json(
    { success: false, error: left ? `Incorrect code. ${left} attempt${left === 1 ? '' : 's'} left.` : 'Incorrect code.' },
    { status: 401 }
  );
}

/**
 * Verifies an SMS code.
 * - purpose 'signin' (default): signs in the account with this number. For a new number the first
 *   call answers { needsProfile: true } without using up the code; the client then sends
 *   name + termsAccepted with the same code to create the account.
 * - purpose 'link': adds the number to the signed-in account.
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as VerifyBody | null;
    const phone = normalizeIndianMobile(body?.phone);
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    if (!phone || !/^\d{6}$/.test(code)) {
      return NextResponse.json({ success: false, error: 'Enter the 6-digit code sent to your mobile.' }, { status: 400 });
    }
    const purpose = body?.purpose === 'link' ? 'link' : 'signin';

    // Per-number throttle on top of the per-code attempt limit (rotating IPs cannot brute-force a number).
    const throttle = await checkRateLimitDistributed(`otp-verify:${crypto.createHash('sha256').update(phone).digest('hex')}`, 'login');
    if (!throttle.allowed) {
      const limited = NextResponse.json(
        { success: false, error: `Too many attempts for this number. Try again in ${Math.ceil(throttle.resetSeconds / 60)} minutes.` },
        { status: 429 }
      );
      applyRateLimitHeaders(limited.headers, throttle);
      return limited;
    }

    if (purpose === 'link') {
      const user = await getAuthenticatedUser(request);
      if (!user) {
        return NextResponse.json({ success: false, error: 'Authentication required. Please sign in.' }, { status: 401 });
      }
      const checked = await checkOtp(phone, code, 'link', { consume: true });
      if (!checked.ok) return otpError(checked);
      const linked = await linkPhoneToUser(user.id, phone);
      if (!linked.valid) return NextResponse.json({ success: false, error: linked.error }, { status: linked.statusCode });
      return NextResponse.json({ success: true, user: linked.user, message: 'Mobile number verified' });
    }

    const name = typeof body?.name === 'string' ? sanitizeString(body.name).slice(0, 120) : '';
    const precheck = await checkOtp(phone, code, 'signin', { consume: false });
    if (!precheck.ok) return otpError(precheck);

    if (!name) {
      const existing = await signInOrRegisterWithPhone(phone);
      if (existing.status === 'needs_profile') {
        return NextResponse.json({ success: false, needsProfile: true, message: 'New number: tell us your name to create an account.' });
      }
    } else if (name.length < 2 || name.length > 100 || body?.termsAccepted !== true) {
      // Checked before the code is used up, so the user can correct the form and retry.
      return NextResponse.json(
        { success: false, error: name.length < 2 || name.length > 100 ? 'Full name must be 2 to 100 characters.' : 'You must accept the terms of service and SEBI disclosures.' },
        { status: 400 }
      );
    }

    const consumed = await checkOtp(phone, code, 'signin', { consume: true });
    if (!consumed.ok) return otpError(consumed);

    const result = await signInOrRegisterWithPhone(phone, {
      name,
      termsAccepted: body?.termsAccepted === true,
      investorCategory: body?.investorCategory,
    });
    if (result.status === 'error') {
      return NextResponse.json({ success: false, error: result.error }, { status: result.statusCode });
    }
    if (result.status === 'needs_profile') {
      return NextResponse.json({ success: false, needsProfile: true });
    }

    const { token, expiresAt } = await createSession(result.user.id, body?.rememberMe === true);
    const response = NextResponse.json({
      success: true,
      user: result.user,
      created: result.created,
      message: result.created ? 'Account created' : 'Signed in successfully',
    });
    response.cookies.set('ipolens_session', token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: Math.floor((expiresAt.getTime() - Date.now()) / 1000),
    });
    return response;
  } catch (err) {
    if (err instanceof DatabaseUnavailableError) {
      return NextResponse.json(
        { success: false, error: 'Authentication service temporarily unavailable. Please try again.' },
        { status: 503 }
      );
    }
    console.error('[API] /api/auth/otp/verify:', err);
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
