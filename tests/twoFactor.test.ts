import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/testDb';
import { hashPassword } from '@/lib/security/passwordHash';
import { base32Decode, base32Encode, matchTotpStep, totpCode, totpStep } from '@/lib/security/totp';
import { openSecret, sealSecret } from '@/lib/security/panEncryption';
import { FRESH_SIGN_IN_MS, deleteExpiredSessions, sessionRowId } from '@/lib/security/session';
import { POST as signinPost } from '@/app/api/auth/signin/route';
import { POST as codePost } from '@/app/api/auth/two-factor/route';
import { GET as meGet } from '@/app/api/auth/me/route';
import { DELETE as tfDelete, GET as tfGet, POST as tfPost, PUT as tfPut } from '@/app/api/user/two-factor/route';
import { TWO_FACTOR_CHALLENGE_MS, verifyTwoFactorCode } from '@/services/twoFactorStore';
import { schema, type Database } from '@/db';

const PASSWORD = 'StrongPassword#2026';
const cookieFrom = (res: Response, name: string) =>
  res.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith(`${name}=`) && c.length > name.length + 1) ?? '';

function req(path: string, method: string, cookie = '', body?: unknown): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe('TOTP', () => {
  it('matches the RFC 6238 SHA-1 test vectors', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    // The RFC lists 8 digits; 6-digit codes are their last six.
    for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']] as const) {
      expect(totpCode(secret, totpStep(seconds * 1000)), String(seconds)).toBe(code);
    }
  });

  it('accepts one step of clock drift and nothing further away', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    const now = 1_800_000_000_000;
    const step = totpStep(now);
    for (const [offset, ok] of [[-2, false], [-1, true], [0, true], [1, true], [2, false]] as const) {
      expect(matchTotpStep(secret, totpCode(secret, step + offset), now), String(offset)).toBe(ok ? step + offset : null);
    }
    expect(matchTotpStep(secret, '12345', now)).toBeNull();
  });

  it('round-trips base32 and sealed secrets, and refuses tampering or another purpose', () => {
    const bytes = Buffer.from([0, 255, 1, 128, 77, 3, 9]);
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    const sealed = sealSecret('two-factor', 'MixedCase');
    expect(openSecret('two-factor', sealed)).toBe('MixedCase');
    expect(() => openSecret('other', sealed)).toThrow();
    expect(() => openSecret('two-factor', sealed.slice(0, -2) + 'AA')).toThrow();
  });
});

describe('Two-factor sign-in', () => {
  let db: Database;
  let close: () => Promise<void>;
  let userId: string;
  let email: string;
  let n = 0;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    ({ db, close } = await createTestDatabase());
    // Rate limits are per account and live for the whole file, so each test gets its own.
    userId = `usr_tf_${++n}`;
    email = `tf${n}@example.com`;
    const { hash, salt } = hashPassword(PASSWORD);
    await db.insert(schema.usersTable).values({ id: userId, name: 'Two Factor', email, passwordHash: hash, salt });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    await close();
  });

  const signIn = (rememberMe = false) => signinPost(req('/api/auth/signin', 'POST', '', { email, password: PASSWORD, rememberMe }));
  const nextStep = () => vi.setSystemTime(Date.now() + 30_000);
  const currentCode = (secret: string) => totpCode(secret, totpStep(Date.now()));

  async function enrol() {
    const cookie = cookieFrom(await signIn(), 'ipolens_session');
    const setup = await (await tfPost(req('/api/user/two-factor', 'POST', cookie))).json();
    const secret = setup.data.secret as string;
    const res = await tfPut(req('/api/user/two-factor', 'PUT', cookie, { code: currentCode(secret) }));
    expect(res.status).toBe(200);
    nextStep();
    return { cookie, secret, recoveryCodes: (await res.json()).data.recoveryCodes as string[], setup: setup.data };
  }

  it('is off by default and sign-in is unchanged', async () => {
    const res = await signIn();
    const cookie = cookieFrom(res, 'ipolens_session');
    expect((await res.json()).user.email).toBe(email);
    const status = (await (await tfGet(req('/api/user/two-factor', 'GET', cookie))).json()).data;
    expect(status).toEqual({ available: true, enabled: false, recoveryCodesLeft: 0, canSetUp: true });
  });

  it('asks for a code after the password and gives no session or profile before it', async () => {
    const { secret, setup } = await enrol();
    expect(setup.uri).toContain(`secret=${secret}`);
    expect(setup.qr.length).toBeGreaterThan(20);

    const first = await signIn(true);
    expect(await first.json()).toEqual({ success: true, twoFactorRequired: true });
    expect(cookieFrom(first, 'ipolens_session')).toBe('');
    const challenge = cookieFrom(first, 'ipolens_2fa');
    expect(first.headers.getSetCookie().join()).toMatch(/ipolens_2fa=[^;]+;.*HttpOnly.*SameSite=strict/i);

    const second = await codePost(req('/api/auth/two-factor', 'POST', challenge, { code: currentCode(secret) }));
    expect(second.status).toBe(200);
    const session = cookieFrom(second, 'ipolens_session');
    expect((await meGet(req('/api/auth/me', 'GET', session))).status).toBe(200);
    expect(second.headers.getSetCookie().join()).toMatch(/Max-Age=2591999|Max-Age=2592000/); // "remember me" survives the second step

    // The challenge is single use.
    nextStep();
    expect((await codePost(req('/api/auth/two-factor', 'POST', challenge, { code: currentCode(secret) }))).status).toBe(401);
  });

  it('stores neither the secret, the recovery codes nor the challenge in readable form', async () => {
    const { secret, recoveryCodes } = await enrol();
    const challenge = cookieFrom(await signIn(), 'ipolens_2fa').split('=')[1];
    const dump = JSON.stringify([await db.select().from(schema.userTwoFactorTable), await db.select().from(schema.twoFactorChallengesTable)]);
    expect(recoveryCodes).toHaveLength(10);
    for (const value of [secret, challenge, recoveryCodes[0], recoveryCodes[0].replaceAll('-', '')]) expect(dump).not.toContain(value);
  });

  it('accepts a code only once, even for simultaneous requests', async () => {
    const { secret, recoveryCodes } = await enrol();
    const code = currentCode(secret);
    expect((await Promise.all([1, 2, 3].map(() => verifyTwoFactorCode(userId, code)))).filter(Boolean)).toHaveLength(1);
    const recovery = recoveryCodes[3].toUpperCase();
    expect((await Promise.all([1, 2, 3].map(() => verifyTwoFactorCode(userId, recovery)))).filter(Boolean)).toHaveLength(1);
    const [row] = await db.select().from(schema.userTwoFactorTable);
    expect(row.recoveryCodeHashes).toHaveLength(9);
  });

  it('ends a challenge after five wrong codes or five minutes', async () => {
    const { secret } = await enrol();
    let challenge = cookieFrom(await signIn(), 'ipolens_2fa');
    for (let i = 0; i < 5; i++) {
      expect((await codePost(req('/api/auth/two-factor', 'POST', challenge, { code: '000000' }))).status).toBe(401);
    }
    const dead = await codePost(req('/api/auth/two-factor', 'POST', challenge, { code: currentCode(secret) }));
    expect((await dead.json()).restart).toBe(true);

    challenge = cookieFrom(await signIn(), 'ipolens_2fa');
    vi.setSystemTime(Date.now() + TWO_FACTOR_CHALLENGE_MS + 1000);
    expect((await codePost(req('/api/auth/two-factor', 'POST', challenge, { code: currentCode(secret) }))).status).toBe(401);
  });

  it('caps guesses per account across restarted sign-ins', async () => {
    const { secret } = await enrol(); // one of the ten attempts
    const statuses: number[] = [];
    for (let round = 0; round < 3; round++) {
      const challenge = cookieFrom(await signIn(), 'ipolens_2fa');
      for (let i = 0; i < 4; i++) statuses.push((await codePost(req('/api/auth/two-factor', 'POST', challenge, { code: '000000' }))).status);
    }
    expect(statuses.filter((s) => s === 401)).toHaveLength(9);
    const challenge = cookieFrom(await signIn(), 'ipolens_2fa');
    expect((await codePost(req('/api/auth/two-factor', 'POST', challenge, { code: currentCode(secret) }))).status).toBe(429);
  });

  it('needs a fresh sign-in to start and a code to stop', async () => {
    const stale = cookieFrom(await signIn(), 'ipolens_session');
    vi.setSystemTime(Date.now() + FRESH_SIGN_IN_MS + 1000);
    const refused = await tfPost(req('/api/user/two-factor', 'POST', stale));
    expect(refused.status).toBe(403);
    expect((await refused.json()).signInAgain).toBe(true);

    const { cookie, recoveryCodes } = await enrol();
    // Turning it on signs every other device out.
    expect((await meGet(req('/api/auth/me', 'GET', stale))).status).toBe(401);
    expect((await meGet(req('/api/auth/me', 'GET', cookie))).status).toBe(200);
    // A second set-up cannot replace the active secret.
    expect((await tfPost(req('/api/user/two-factor', 'POST', cookie))).status).toBe(409);
    expect((await tfDelete(req('/api/user/two-factor', 'DELETE', cookie, { code: '000000' }))).status).toBe(403);
    expect((await tfDelete(req('/api/user/two-factor', 'DELETE', cookie, { code: recoveryCodes[0] }))).status).toBe(200);
    expect((await (await signIn()).json()).user.email).toBe(email);
  });

  it('keeps asking enrolled accounts when the set-up flag is off', async () => {
    await enrol();
    vi.stubEnv('FEATURE_FLAGS', 'two_factor_setup=off');
    expect((await (await signIn()).json()).twoFactorRequired).toBe(true);
  });

  it('does not break sign-in when the code is deployed before migration 0012', async () => {
    await db.execute(sql`drop table user_two_factor`);
    expect((await (await signIn()).json()).user.email).toBe(email);
  });

  it('refuses sign-in when the two-factor check itself fails', async () => {
    await enrol();
    await db.execute(sql`alter table user_two_factor rename column enabled_at to broken`);
    const res = await signIn();
    expect(res.status).toBe(500);
    expect(cookieFrom(res, 'ipolens_session')).toBe('');
  });
});

describe('Session tokens at rest', () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ db, close } = await createTestDatabase());
    const { hash, salt } = hashPassword(PASSWORD);
    await db.insert(schema.usersTable).values({ id: 'usr_s', name: 'S', email: 's@example.com', passwordHash: hash, salt });
  });
  afterEach(() => close());
  const me = async (token: string) => (await meGet(req('/api/auth/me', 'GET', `ipolens_session=${token}`))).status;
  const expiresAt = new Date(Date.now() + 3_600_000);

  it('keeps sessions from before hashing working', async () => {
    await db.insert(schema.sessionsTable).values({ id: 'sess_legacy', userId: 'usr_s', expiresAt });
    expect(await me('sess_legacy')).toBe(200);
  });

  it('does not accept a stored hash as a token', async () => {
    const id = sessionRowId('sess_real');
    await db.insert(schema.sessionsTable).values({ id, userId: 'usr_s', expiresAt });
    expect(await me(id)).toBe(401);
    expect(await me('sess_real')).toBe(200);
  });

  it('housekeeping removes only expired rows', async () => {
    await db.insert(schema.sessionsTable).values([
      { id: 'a', userId: 'usr_s', expiresAt: new Date(Date.now() - 1000) },
      { id: 'b', userId: 'usr_s', expiresAt },
    ]);
    expect(await deleteExpiredSessions()).toBe(1);
    expect((await db.select().from(schema.sessionsTable).where(eq(schema.sessionsTable.userId, 'usr_s'))).map((r) => r.id)).toEqual(['b']);
  });
});
