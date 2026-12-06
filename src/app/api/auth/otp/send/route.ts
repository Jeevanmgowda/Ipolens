import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { applyRateLimitHeaders, checkRateLimitDistributed, getClientIp } from '@/lib/security/rateLimiter';
import { maskPhone, normalizeIndianMobile } from '@/lib/security/phone';
import { getAuthenticatedUser } from '@/lib/security/session';
import { SmsDeliveryError, SmsNotConfiguredError, isSmsConfigured, sendOtpSms } from '@/lib/services/sms.service';
import { OTP_RESEND_COOLDOWN_MS, OTP_TTL_MS, createOtpChallenge, discardOtpChallenge, resendWaitSeconds, type OtpPurpose } from '@/services/phoneOtp';
import { DatabaseUnavailableError } from '@/db';

export const dynamic = 'force-dynamic';

/**
 * Sends a 6-digit sign-in code by SMS.
 * Body: { phone: string, purpose?: 'signin' | 'link' } — 'link' adds the number to the signed-in account.
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as { phone?: unknown; purpose?: unknown } | null;
    const phone = normalizeIndianMobile(body?.phone);
    if (!phone) {
      return NextResponse.json({ success: false, error: 'Enter a valid 10-digit Indian mobile number.' }, { status: 400 });
    }
    const purpose: OtpPurpose = body?.purpose === 'link' ? 'link' : 'signin';
    if (purpose === 'link' && !(await getAuthenticatedUser(request))) {
      return NextResponse.json({ success: false, error: 'Authentication required. Please sign in.' }, { status: 401 });
    }
    if (!isSmsConfigured()) {
      return NextResponse.json({ success: false, error: new SmsNotConfiguredError().message }, { status: 503 });
    }

    // SMS costs money: limit per number and per network address, independent of each other.
    const phoneKey = `otp:${crypto.createHash('sha256').update(phone).digest('hex')}`;
    for (const key of [phoneKey, `otp-ip:${getClientIp(request)}`]) {
      const limit = await checkRateLimitDistributed(key, 'otpSend');
      if (!limit.allowed) {
        const res = NextResponse.json(
          { success: false, error: `Too many codes requested. Try again in ${Math.ceil(limit.resetSeconds / 60)} minutes.` },
          { status: 429 }
        );
        applyRateLimitHeaders(res.headers, limit);
        return res;
      }
    }

    const wait = await resendWaitSeconds(phone);
    if (wait > 0) {
      return NextResponse.json(
        { success: false, error: `Please wait ${wait} seconds before requesting a new code.`, resendInSeconds: wait },
        { status: 429 }
      );
    }

    const { challengeId, code } = await createOtpChallenge(phone, purpose);
    try {
      await sendOtpSms(phone, code);
    } catch (err) {
      await discardOtpChallenge(challengeId);
      throw err;
    }

    return NextResponse.json({
      success: true,
      phone: maskPhone(phone),
      expiresInSeconds: Math.round(OTP_TTL_MS / 1000),
      resendInSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
    });
  } catch (err) {
    if (err instanceof SmsNotConfiguredError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 503 });
    }
    if (err instanceof SmsDeliveryError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 502 });
    }
    if (err instanceof DatabaseUnavailableError) {
      return NextResponse.json(
        { success: false, error: 'Authentication service temporarily unavailable. Please try again.' },
        { status: 503 }
      );
    }
    console.error('[API] /api/auth/otp/send:', err);
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
