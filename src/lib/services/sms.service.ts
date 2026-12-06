/**
 * Sends one-time sign-in codes by SMS.
 *
 * Providers (SMS_PROVIDER):
 *  - msg91   — recommended for India (DLT-registered OTP template). Needs MSG91_AUTH_KEY and
 *              MSG91_TEMPLATE_ID; the template must contain the variable `##otp##` (or set
 *              MSG91_OTP_VAR to the variable name your template uses).
 *  - twilio  — TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER (or
 *              TWILIO_MESSAGING_SERVICE_SID). Indian delivery still needs DLT registration.
 *  - console — development only: the code is printed to the server log. Never used in production.
 *
 * Unset: `console` in development, disabled in production (OTP sign-in returns 503).
 */

export type SmsProvider = 'msg91' | 'twilio' | 'console';

export class SmsNotConfiguredError extends Error {
  constructor() {
    super('SMS sign-in is not configured on this server.');
    this.name = 'SmsNotConfiguredError';
  }
}

export class SmsDeliveryError extends Error {
  constructor(message = 'Could not send the SMS. Try again in a moment.') {
    super(message);
    this.name = 'SmsDeliveryError';
  }
}

const SEND_TIMEOUT_MS = 10_000;

export function resolveSmsProvider(env: Record<string, string | undefined> = process.env): SmsProvider | null {
  const raw = (env.SMS_PROVIDER || '').trim().toLowerCase();
  const isProd = env.NODE_ENV === 'production';
  if (raw === 'msg91') return env.MSG91_AUTH_KEY && env.MSG91_TEMPLATE_ID ? 'msg91' : null;
  if (raw === 'twilio') {
    const hasSender = env.TWILIO_FROM_NUMBER || env.TWILIO_MESSAGING_SERVICE_SID;
    return env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && hasSender ? 'twilio' : null;
  }
  if (raw === 'console' || !raw) return isProd ? null : 'console';
  return null;
}

export function isSmsConfigured(): boolean {
  return resolveSmsProvider() !== null;
}

async function postWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal, redirect: 'error', cache: 'no-store' });
  } catch {
    throw new SmsDeliveryError();
  } finally {
    clearTimeout(timer);
  }
}

async function sendViaMsg91(e164: string, code: string): Promise<void> {
  const otpVar = (process.env.MSG91_OTP_VAR || 'otp').trim();
  const res = await postWithTimeout('https://control.msg91.com/api/v5/flow', {
    method: 'POST',
    headers: {
      authkey: process.env.MSG91_AUTH_KEY as string,
      'Content-Type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      template_id: process.env.MSG91_TEMPLATE_ID,
      short_url: '0',
      recipients: [{ mobiles: e164.replace(/^\+/, ''), [otpVar]: code }],
    }),
  });
  const data = (await res.json().catch(() => null)) as { type?: string } | null;
  if (!res.ok || data?.type === 'error') {
    console.warn('[SMS] MSG91 rejected the message', { status: res.status });
    throw new SmsDeliveryError();
  }
}

async function sendViaTwilio(e164: string, code: string): Promise<void> {
  const sid = process.env.TWILIO_ACCOUNT_SID as string;
  const auth = Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
  let body = `${code} is your IPOLENS sign-in code. It expires in 5 minutes. Do not share it with anyone.`;
  // WebOTP origin-bound line: lets Android Chrome fill the code in automatically.
  try {
    const host = process.env.NEXT_PUBLIC_SITE_URL ? new URL(process.env.NEXT_PUBLIC_SITE_URL).host : '';
    if (host) body += `\n\n@${host} #${code}`;
  } catch {
    // malformed site URL: plain message
  }
  const form = new URLSearchParams({ To: e164, Body: body });
  if (process.env.TWILIO_MESSAGING_SERVICE_SID) form.set('MessagingServiceSid', process.env.TWILIO_MESSAGING_SERVICE_SID);
  else form.set('From', process.env.TWILIO_FROM_NUMBER as string);
  const res = await postWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  if (!res.ok) {
    console.warn('[SMS] Twilio rejected the message', { status: res.status });
    throw new SmsDeliveryError();
  }
}

/** Test hook: replaces delivery (e.g. to capture the code). */
let deliveryOverride: ((e164: string, code: string) => Promise<void>) | null = null;
export function setSmsDeliveryForTesting(fn: ((e164: string, code: string) => Promise<void>) | null): void {
  deliveryOverride = fn;
}

export async function sendOtpSms(e164: string, code: string): Promise<void> {
  if (deliveryOverride) return deliveryOverride(e164, code);
  const provider = resolveSmsProvider();
  if (!provider) throw new SmsNotConfiguredError();
  if (provider === 'msg91') return sendViaMsg91(e164, code);
  if (provider === 'twilio') return sendViaTwilio(e164, code);
  // Development only (resolveSmsProvider never returns 'console' in production).
  console.info(`[SMS:dev] OTP for ${e164}: ${code}`);
}
