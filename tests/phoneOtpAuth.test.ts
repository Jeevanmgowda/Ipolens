import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import { createTestDatabase } from './helpers/testDb';
import { POST as otpSend } from '@/app/api/auth/otp/send/route';
import { POST as otpVerify } from '@/app/api/auth/otp/verify/route';
import { POST as signupPost } from '@/app/api/auth/signup/route';
import { GET as meGet } from '@/app/api/auth/me/route';
import { setSmsDeliveryForTesting, resolveSmsProvider } from '@/lib/services/sms.service';
import { clearOtpChallengesForTesting } from '@/services/phoneOtp';
import { maskPhone, normalizeIndianMobile, accountContactLabel } from '@/lib/security/phone';
import { schema } from '@/db';

let ipCounter = 1;
function req(path: string, body: unknown, cookie = ''): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      // A fresh client IP per request keeps the per-IP limiter out of the way.
      'x-forwarded-for': `198.51.100.${ipCounter++ % 250}`,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

function sessionCookie(res: Response): string {
  return (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).find((c) => c.startsWith('ipolens_session=')) ?? '';
}

describe('phone number helpers', () => {
  it('normalises Indian mobiles and rejects everything else', () => {
    expect(normalizeIndianMobile('98765 43210')).toBe('+919876543210');
    expect(normalizeIndianMobile('+91 98765-43210')).toBe('+919876543210');
    expect(normalizeIndianMobile('919876543210')).toBe('+919876543210');
    expect(normalizeIndianMobile('09876543210')).toBe('+919876543210');
    expect(normalizeIndianMobile('5876543210')).toBeNull(); // not a mobile prefix
    expect(normalizeIndianMobile('+14155550100')).toBeNull(); // other countries refused (toll fraud)
    expect(normalizeIndianMobile('98765')).toBeNull();
    expect(normalizeIndianMobile(12345)).toBeNull();
  });

  it('masks numbers and labels phone-only accounts by number', () => {
    expect(maskPhone('+919876543210')).toBe('+91 98•••••210');
    expect(accountContactLabel({ email: '919876543210@phone.ipolens.invalid', phone: '+919876543210' })).toBe('+91 98765 43210');
    expect(accountContactLabel({ email: 'a@b.com', phone: '+919876543210' })).toBe('a@b.com');
  });

  it('never uses the console SMS provider in production', () => {
    expect(resolveSmsProvider({ NODE_ENV: 'production' })).toBeNull();
    expect(resolveSmsProvider({ NODE_ENV: 'production', SMS_PROVIDER: 'console' })).toBeNull();
    expect(resolveSmsProvider({ NODE_ENV: 'development' })).toBe('console');
    expect(resolveSmsProvider({ NODE_ENV: 'production', SMS_PROVIDER: 'msg91', MSG91_AUTH_KEY: 'k', MSG91_TEMPLATE_ID: 't' })).toBe('msg91');
    expect(resolveSmsProvider({ NODE_ENV: 'production', SMS_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: 'a' })).toBeNull();
  });
});

describe('mobile OTP sign-in', () => {
  let close: (() => Promise<void>) | null = null;
  let db: Awaited<ReturnType<typeof createTestDatabase>>['db'];
  const sent: Array<{ phone: string; code: string }> = [];
  const lastCode = () => sent[sent.length - 1].code;

  beforeEach(async () => {
    const handle = await createTestDatabase();
    db = handle.db;
    close = handle.close;
    sent.length = 0;
    clearOtpChallengesForTesting();
    setSmsDeliveryForTesting(async (phone, code) => {
      sent.push({ phone, code });
    });
  });

  afterEach(async () => {
    setSmsDeliveryForTesting(null);
    await close?.();
  });

  it('creates an account for a new number, then signs it in', async () => {
    const send = await otpSend(req('/api/auth/otp/send', { phone: '9876543210' }));
    expect(send.status).toBe(200);
    const sendBody = await send.json();
    expect(sendBody).toMatchObject({ success: true, phone: '+91 98•••••210' });
    expect(JSON.stringify(sendBody)).not.toContain(lastCode()); // the code never comes back in the response
    expect(sent[0].phone).toBe('+919876543210');

    // Stored hashed, not in plain text.
    const [row] = await db.select().from(schema.phoneOtpChallengesTable);
    expect(row.codeHash).not.toContain(lastCode());

    // Right code, unknown number: asks for a profile without using up the code.
    const first = await otpVerify(req('/api/auth/otp/verify', { phone: '9876543210', code: lastCode() }));
    expect(await first.json()).toMatchObject({ success: false, needsProfile: true });
    expect(sessionCookie(first)).toBe('');

    // Terms are required.
    const noTerms = await otpVerify(req('/api/auth/otp/verify', { phone: '9876543210', code: lastCode(), name: 'Asha Rao' }));
    expect(noTerms.status).toBe(400);

    // ...and the refused attempt did not use up the code.
    const created = await otpVerify(
      req('/api/auth/otp/verify', { phone: '9876543210', code: lastCode(), name: 'Asha Rao', termsAccepted: true })
    );
    expect(created.status).toBe(200);
    const createdBody = await created.json();
    expect(createdBody).toMatchObject({ success: true, created: true, user: { name: 'Asha Rao', phone: '+919876543210' } });
    const cookie = sessionCookie(created);
    expect(cookie).toMatch(/^ipolens_session=sess_/);

    const me = await meGet(new NextRequest('http://localhost/api/auth/me', { headers: { cookie } }));
    expect((await me.json()).user.phone).toBe('+919876543210');

    // Codes are single use.
    const replay = await otpVerify(req('/api/auth/otp/verify', { phone: '9876543210', code: lastCode() }));
    expect(replay.status).toBe(400);

    // Next time: straight sign-in, no profile needed.
    await db.update(schema.phoneOtpChallengesTable).set({ createdAt: new Date(Date.now() - 60_000) });
    await otpSend(req('/api/auth/otp/send', { phone: '+91 98765 43210' }));
    const again = await otpVerify(req('/api/auth/otp/verify', { phone: '9876543210', code: lastCode() }));
    expect(await again.json()).toMatchObject({ success: true, created: false });
    expect((await db.select().from(schema.usersTable).where(eq(schema.usersTable.phone, '+919876543210'))).length).toBe(1);
  });

  it('locks a code after 5 wrong guesses', async () => {
    await otpSend(req('/api/auth/otp/send', { phone: '9123456789' }));
    const right = lastCode();
    const wrong = right === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) {
      const res = await otpVerify(req('/api/auth/otp/verify', { phone: '9123456789', code: wrong }));
      expect(res.status).toBe(401);
    }
    const fifth = await otpVerify(req('/api/auth/otp/verify', { phone: '9123456789', code: wrong }));
    expect(fifth.status).toBe(429);
    const late = await otpVerify(req('/api/auth/otp/verify', { phone: '9123456789', code: right }));
    expect(late.status).toBe(429);
  });

  it('enforces a resend cooldown and rejects foreign numbers', async () => {
    expect((await otpSend(req('/api/auth/otp/send', { phone: '9000000001' }))).status).toBe(200);
    const tooSoon = await otpSend(req('/api/auth/otp/send', { phone: '9000000001' }));
    expect(tooSoon.status).toBe(429);
    expect((await tooSoon.json()).resendInSeconds).toBeGreaterThan(0);
    expect((await otpSend(req('/api/auth/otp/send', { phone: '+14155550100' }))).status).toBe(400);
    expect(sent).toHaveLength(1);
  });

  it('links a verified number to a signed-in email account, once', async () => {
    const signup = await signupPost(
      req('/api/auth/signup', {
        name: 'Ravi Kumar',
        email: 'ravi.kumar@example.com',
        password: 'a-Strong-pass-2026',
        investorCategory: 'Retail',
        termsAccepted: true,
      })
    );
    expect(signup.status).toBeLessThan(300);
    const cookie = sessionCookie(signup);

    // Linking needs a session.
    expect((await otpSend(req('/api/auth/otp/send', { phone: '9988776655', purpose: 'link' }))).status).toBe(401);

    expect((await otpSend(req('/api/auth/otp/send', { phone: '9988776655', purpose: 'link' }, cookie))).status).toBe(200);
    const linked = await otpVerify(req('/api/auth/otp/verify', { phone: '9988776655', code: lastCode(), purpose: 'link' }, cookie));
    expect(await linked.json()).toMatchObject({ success: true, user: { email: 'ravi.kumar@example.com', phone: '+919988776655' } });

    // The number now signs in to the same account.
    await db.update(schema.phoneOtpChallengesTable).set({ createdAt: new Date(Date.now() - 60_000) });
    await otpSend(req('/api/auth/otp/send', { phone: '9988776655' }));
    const viaPhone = await otpVerify(req('/api/auth/otp/verify', { phone: '9988776655', code: lastCode() }));
    expect((await viaPhone.json()).user.email).toBe('ravi.kumar@example.com');

    // A sign-in code cannot be used to link, and vice versa.
    await db.update(schema.phoneOtpChallengesTable).set({ createdAt: new Date(Date.now() - 60_000) });
    await otpSend(req('/api/auth/otp/send', { phone: '9988776600' }));
    const crossPurpose = await otpVerify(req('/api/auth/otp/verify', { phone: '9988776600', code: lastCode(), purpose: 'link' }, cookie));
    expect(crossPurpose.status).toBe(400);
  });
});
