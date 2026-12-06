import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/testDb';
import { POST as signupPost } from '@/app/api/auth/signup/route';
import { POST as signinPost } from '@/app/api/auth/signin/route';
import { GET as meGet } from '@/app/api/auth/me/route';
import { DELETE as lockDelete, GET as lockGet, PATCH as lockPatch, PUT as lockPut } from '@/app/api/user/app-lock/route';
import { POST as lockVerify } from '@/app/api/user/app-lock/verify/route';
import { FRESH_SIGN_IN_MS } from '@/lib/security/session';
import { schema } from '@/db';

const BASE = 'http://localhost:3000';
const EMAIL = 'lock.owner@example.com';
const PASSWORD = 'StrongPassword#2026';

function sessionCookie(res: Response): string {
  const raw = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).find((c) => c.startsWith('ipolens_session='));
  return raw ?? '';
}

function req(path: string, method: string, cookie: string, body?: unknown, ip = '203.0.113.20'): NextRequest {
  return new NextRequest(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', cookie, 'x-forwarded-for': ip },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Signs up (device A) and signs in again (device B): two sessions for one account. */
async function twoDevices(): Promise<{ a: string; b: string }> {
  const signup = await signupPost(
    req('/api/auth/signup', 'POST', '', {
      name: 'Lock Owner',
      email: EMAIL,
      password: PASSWORD,
      investorCategory: 'Retail',
      termsAccepted: true,
    })
  );
  expect(signup.status).toBe(200);
  const signin = await signinPost(req('/api/auth/signin', 'POST', '', { email: EMAIL, password: PASSWORD }, '203.0.113.21'));
  expect(signin.status).toBe(200);
  return { a: sessionCookie(signup), b: sessionCookie(signin) };
}

/** Moves the clock past the fresh-sign-in window, so the old PIN is required again. */
function ageSessions(): void {
  vi.setSystemTime(Date.now() + FRESH_SIGN_IN_MS + 60_000);
}

describe('Account-wide app lock', () => {
  let close: (() => Promise<void>) | null = null;
  let db: Awaited<ReturnType<typeof createTestDatabase>>['db'];

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const handle = await createTestDatabase();
    db = handle.db;
    close = handle.close;
  });

  afterEach(async () => {
    vi.useRealTimers();
    await close?.();
    close = null;
  });

  it('applies a PIN set on one device to the account on every other device', async () => {
    const { a, b } = await twoDevices();

    let res = await lockGet(req('/api/user/app-lock', 'GET', b));
    expect((await res.json()).data.enabled).toBe(false);

    res = await lockPut(req('/api/user/app-lock', 'PUT', a, { pin: '4826', autoLockSeconds: 300 }));
    expect(res.status).toBe(200);

    res = await lockGet(req('/api/user/app-lock', 'GET', b));
    const status = (await res.json()).data;
    expect(status).toMatchObject({ enabled: true, pinLength: 4, autoLockSeconds: 300 });

    // Device B unlocks with the PIN chosen on device A.
    res = await lockVerify(req('/api/user/app-lock/verify', 'POST', b, { pin: '4826' }));
    expect(res.status).toBe(200);

    // Only a hash is stored.
    const [row] = await db.select().from(schema.userAppLocksTable);
    expect(row.pinHash).not.toContain('4826');
    expect(row.pinSalt).toBeTruthy();

    // Auto-lock changes follow the account too.
    res = await lockPatch(req('/api/user/app-lock', 'PATCH', b, { autoLockSeconds: 0 }));
    expect(res.status).toBe(200);
    res = await lockGet(req('/api/user/app-lock', 'GET', a));
    expect((await res.json()).data.autoLockSeconds).toBe(0);
  });

  it('rejects weak or malformed PINs and unknown auto-lock times', async () => {
    const { a } = await twoDevices();
    for (const pin of ['1234', '0000', '12', '1234567', 'abcd']) {
      const res = await lockPut(req('/api/user/app-lock', 'PUT', a, { pin }));
      expect(res.status, pin).toBe(400);
    }
    const res = await lockPut(req('/api/user/app-lock', 'PUT', a, { pin: '4826', autoLockSeconds: 7 }));
    expect(res.status).toBe(400);
  });

  it('counts wrong PINs across devices and signs the device out on the fifth', async () => {
    const { a, b } = await twoDevices();
    await lockPut(req('/api/user/app-lock', 'PUT', a, { pin: '4826' }));

    for (const [cookie, left] of [[a, 4], [b, 3], [a, 2], [b, 1]] as const) {
      const res = await lockVerify(req('/api/user/app-lock/verify', 'POST', cookie, { pin: '9999' }));
      expect(res.status).toBe(403);
      expect((await res.json()).attemptsLeft).toBe(left);
    }
    const res = await lockVerify(req('/api/user/app-lock/verify', 'POST', b, { pin: '9999' }));
    expect(res.status).toBe(401);
    expect((await res.json()).signedOut).toBe(true);
    expect(res.headers.getSetCookie().join(';')).toMatch(/ipolens_session=;/);

    // Device B's session is gone; device A still works, and the counter starts again.
    expect((await meGet(req('/api/auth/me', 'GET', b))).status).toBe(401);
    expect((await lockVerify(req('/api/user/app-lock/verify', 'POST', a, { pin: '4826' }))).status).toBe(200);
    const [row] = await db.select().from(schema.userAppLocksTable);
    expect(row.failedAttempts).toBe(0);
  });

  it('needs the current PIN to change or remove it, except right after signing in', async () => {
    const { a, b } = await twoDevices();
    await lockPut(req('/api/user/app-lock', 'PUT', a, { pin: '4826' }));
    ageSessions();

    let res = await lockGet(req('/api/user/app-lock', 'GET', a));
    expect((await res.json()).data.canResetWithoutPin).toBe(false);

    res = await lockPut(req('/api/user/app-lock', 'PUT', a, { pin: '7351' }));
    expect(res.status).toBe(403);
    res = await lockPut(req('/api/user/app-lock', 'PUT', a, { pin: '7351', currentPin: '1111' }));
    expect(res.status).toBe(403);
    res = await lockDelete(req('/api/user/app-lock', 'DELETE', b, { pin: '1111' }));
    expect(res.status).toBe(403);

    res = await lockPut(req('/api/user/app-lock', 'PUT', a, { pin: '7351', currentPin: '4826' }));
    expect(res.status).toBe(200);
    expect((await lockVerify(req('/api/user/app-lock/verify', 'POST', b, { pin: '7351' }))).status).toBe(200);

    // Forgot the PIN: a fresh password sign-in may set a new one without it.
    const signin = await signinPost(req('/api/auth/signin', 'POST', '', { email: EMAIL, password: PASSWORD }, '203.0.113.22'));
    const fresh = sessionCookie(signin);
    res = await lockGet(req('/api/user/app-lock', 'GET', fresh));
    expect((await res.json()).data.canResetWithoutPin).toBe(true);
    res = await lockPut(req('/api/user/app-lock', 'PUT', fresh, { pin: '5093' }));
    expect(res.status).toBe(200);
    expect((await lockVerify(req('/api/user/app-lock/verify', 'POST', a, { pin: '5093' }))).status).toBe(200);

    res = await lockDelete(req('/api/user/app-lock', 'DELETE', a, { pin: '5093' }));
    expect(res.status).toBe(200);
    expect(await db.select().from(schema.userAppLocksTable).where(eq(schema.userAppLocksTable.pinLength, 4))).toHaveLength(0);
  });

  it('requires a session', async () => {
    expect((await lockGet(req('/api/user/app-lock', 'GET', ''))).status).toBe(401);
    expect((await lockVerify(req('/api/user/app-lock/verify', 'POST', '', { pin: '4826' }))).status).toBe(401);
  });
});
