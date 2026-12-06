/**
 * Indian mobile numbers for OTP sign-in.
 *
 * Only +91 mobiles are accepted: IPOLENS serves Indian investors, and refusing other
 * country codes blocks SMS toll fraud (bots requesting OTPs to premium-rate numbers abroad).
 */

/** Returns the number as E.164 (`+91XXXXXXXXXX`), or null when it is not a valid Indian mobile. */
export function normalizeIndianMobile(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 32) return null;
  let digits = input.replace(/[\s\-().]/g, '');
  if (digits.startsWith('+')) {
    if (!digits.startsWith('+91')) return null;
    digits = digits.slice(3);
  } else if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  // Indian mobile numbers are 10 digits and start with 6, 7, 8 or 9.
  if (!/^[6-9]\d{9}$/.test(digits)) return null;
  return `+91${digits}`;
}

/** `+91 98•••••210`: enough to recognise the number, not enough to read it off a screen. */
export function maskPhone(e164: string): string {
  const local = e164.startsWith('+91') ? e164.slice(3) : e164;
  if (local.length < 5) return '•'.repeat(local.length);
  return `+91 ${local.slice(0, 2)}${'•'.repeat(local.length - 5)}${local.slice(-3)}`;
}

/** Placeholder email for accounts created with a mobile number only (users.email is required and unique). */
export const PHONE_ACCOUNT_EMAIL_DOMAIN = 'phone.ipolens.invalid';

export function phoneAccountEmail(e164: string): string {
  return `${e164.replace(/^\+/, '')}@${PHONE_ACCOUNT_EMAIL_DOMAIN}`;
}

export function isPhoneAccountEmail(email: string | undefined | null): boolean {
  return Boolean(email && email.toLowerCase().endsWith(`@${PHONE_ACCOUNT_EMAIL_DOMAIN}`));
}

/** `+91 98765 43210` for display. */
export function formatPhone(e164: string): string {
  const m = /^\+91(\d{5})(\d{5})$/.exec(e164);
  return m ? `+91 ${m[1]} ${m[2]}` : e164;
}

/** What to show as the account's contact: the email, or the mobile number for SMS-only accounts. */
export function accountContactLabel(user: { email: string; phone?: string }): string {
  if (isPhoneAccountEmail(user.email)) return user.phone ? formatPhone(user.phone) : 'Mobile account';
  return user.email;
}
