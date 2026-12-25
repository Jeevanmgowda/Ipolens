import { createSign, generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/testDb';
import { POST as signupPost } from '@/app/api/auth/signup/route';
import { POST as signinPost } from '@/app/api/auth/signin/route';
import { GET as meGet } from '@/app/api/auth/me/route';
import { POST as signoutPost } from '@/app/api/auth/signout/route';
import { GET as googleNonceGet } from '@/app/api/auth/google/nonce/route';
import { POST as googlePost } from '@/app/api/auth/google/route';
import { registeredUsersStore } from '@/services/authStore';
import { decryptPan, hashPanForLookup } from '@/lib/security/panEncryption';
import { sessionRowId } from '@/lib/security/session';
import { schema, setDatabaseForTesting } from '@/db';

function toBase64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64url');
}

function signRs256Jwt(
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  kid: string
): string {
  const header = toBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
  const body = toBase64Url(JSON.stringify(payload));
  const signingInput = `${header}.${body}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKey).toString('base64url');
  return `${signingInput}.${signature}`;
}

function extractCookieHeader(response: Response): string {
  const cookies = response.headers.getSetCookie?.() ?? [];
  return cookies.map((raw) => raw.split(';')[0]).filter(Boolean).join('; ');
}

function extractSessionCookie(response: Response): string {
  const cookies = response.headers.getSetCookie?.() ?? [];
  const match = cookies
    .map((raw) => raw.split(';')[0])
    .find((pair) => pair.startsWith('ipolens_session='));
  return match ?? '';
}

describe('Auth DB persistence and Google OIDC verification', () => {
  let closeDb: (() => Promise<void>) | null = null;
  let dbHandle: Awaited<ReturnType<typeof createTestDatabase>>['db'];
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    savedEnv.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
    savedEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    const handle = await createTestDatabase();
    dbHandle = handle.db;
    closeDb = handle.close;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    if (savedEnv.GOOGLE_CLIENT_ID === undefined) {
      delete process.env.GOOGLE_CLIENT_ID;
    } else {
      process.env.GOOGLE_CLIENT_ID = savedEnv.GOOGLE_CLIENT_ID;
    }
    if (savedEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID === undefined) {
      delete process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    } else {
      process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = savedEnv.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    }
    if (closeDb) {
      await closeDb();
      closeDb = null;
    }
  });

  it('persists signup users, masked primary PAN, and encrypted family PAN, and rejects duplicate emails with 409', async () => {
    const rawPan = 'ABCDE1234F';
    const email = 'db.investor@example.com';

    const signupReq = new NextRequest('http://localhost:3000/api/auth/signup', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-forwarded-for': '203.0.113.10',
      },
      body: JSON.stringify({
        name: 'Ananya Rao',
        email,
        password: 'StrongPassword#2026',
        investorCategory: 'Retail',
        primaryPan: rawPan,
        termsAccepted: true,
      }),
    });

    const signupRes = await signupPost(signupReq);
    expect(signupRes.status).toBe(200);
    const signupJson = await signupRes.json();
    expect(signupJson.success).toBe(true);
    expect(signupJson.token).toBeUndefined();
    expect(signupJson.user.email).toBe(email);
    expect(signupJson.user.primaryPan).toBe('ABCDE****F');
    expect(signupJson.user.primaryPan).not.toBe(rawPan);

    const sessionCookie = extractSessionCookie(signupRes);
    expect(sessionCookie).toMatch(/^ipolens_session=.+/);

    // Check PostgreSQL persistence directly
    const dbUsers = await dbHandle
      .select()
      .from(schema.usersTable)
      .where(eq(schema.usersTable.email, email));
    expect(dbUsers).toHaveLength(1);
    expect(dbUsers[0].primaryPan).toBe('ABCDE****F');
    expect(dbUsers[0].primaryPanHash).toBe(hashPanForLookup(rawPan));

    const storedPans = await dbHandle
      .select()
      .from(schema.familyPansTable)
      .where(eq(schema.familyPansTable.userId, dbUsers[0].id));
    expect(storedPans).toHaveLength(1);
    expect(storedPans[0].pan).toBe('ABCDE****F');
    expect(storedPans[0].panEncrypted).toBeTruthy();
    expect(decryptPan(storedPans[0].panEncrypted!)).toBe(rawPan);

    // Duplicate email must fail with 409 even if in-memory store is cleared
    registeredUsersStore.length = 0;
    const dupReq = new NextRequest('http://localhost:3000/api/auth/signup', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-forwarded-for': '203.0.113.11',
      },
      body: JSON.stringify({
        name: 'Duplicate User',
        email,
        password: 'StrongPassword#2026',
        investorCategory: 'Retail',
        termsAccepted: true,
      }),
    });

    const dupRes = await signupPost(dupReq);
    expect(dupRes.status).toBe(409);
  });

  it('rejects non-string signup fields and non-string primaryPan while keeping blank primaryPan optional', async () => {
    for (const badPrimaryPan of [12345, null, {}, ['ABCDE1234F'], true]) {
      const res = await signupPost(
        new NextRequest('http://localhost:3000/api/auth/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.12' },
          body: JSON.stringify({
            name: 'Type Test',
            email: 'type.test@example.com',
            password: 'StrongPassword#2026',
            primaryPan: badPrimaryPan,
            termsAccepted: true,
          }),
        })
      );
      expect(res.status).toBe(400);
    }

    const malformedRes = await signupPost(
      new NextRequest('http://localhost:3000/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.13' },
        body: JSON.stringify({
          name: 'Malformed Pan',
          email: 'malformed.pan@example.com',
          password: 'StrongPassword#2026',
          primaryPan: 'BADPAN',
          termsAccepted: true,
        }),
      })
    );
    expect(malformedRes.status).toBe(400);
    expect((await malformedRes.json()).error).toContain('Invalid PAN format');

    const blankRes = await signupPost(
      new NextRequest('http://localhost:3000/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.14' },
        body: JSON.stringify({
          name: 'Blank Pan User',
          email: 'blank.pan@example.com',
          password: 'StrongPassword#2026',
          primaryPan: '   ',
          termsAccepted: true,
        }),
      })
    );
    expect(blankRes.status).toBe(200);
    expect((await blankRes.json()).user.primaryPan).toBeUndefined();

    for (const badTerms of ['false', 'true', false, 1, null]) {
      const badTermsRes = await signupPost(
        new NextRequest('http://localhost:3000/api/auth/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.15' },
          body: JSON.stringify({
            name: 'Terms Check',
            email: 'terms.check@example.com',
            password: 'StrongPassword#2026',
            termsAccepted: badTerms,
          }),
        })
      );
      expect(badTermsRes.status).toBe(400);
    }
  });

  it('authenticates via Postgres even when in-memory store is empty, resolves /api/auth/me with panCount, and revokes on signout', async () => {
    const email = 'persisted.user@example.com';
    const password = 'VaultPassword#2026';

    const signupRes = await signupPost(
      new NextRequest('http://localhost:3000/api/auth/signup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': '203.0.113.20',
        },
        body: JSON.stringify({
          name: 'Vikram Nair',
          email,
          password,
          investorCategory: 'bNII',
          primaryPan: 'PQRSX5678K',
          termsAccepted: true,
        }),
      })
    );
    expect(signupRes.status).toBe(200);

    // Wipe in-memory store to prove signin & /api/auth/me run against Postgres
    registeredUsersStore.length = 0;

    const signinRes = await signinPost(
      new NextRequest('http://localhost:3000/api/auth/signin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': '203.0.113.21',
        },
        body: JSON.stringify({ email, password }),
      })
    );
    expect(signinRes.status).toBe(200);
    const signinJson = await signinRes.json();
    expect(signinJson.success).toBe(true);
    expect(signinJson.token).toBeUndefined();
    expect(signinJson.user.email).toBe(email);
    expect(signinJson.user.investorCategory).toBe('bNII');

    const sessionCookie = extractSessionCookie(signinRes);
    expect(sessionCookie).toMatch(/^ipolens_session=.+/);
    const sessionToken = sessionCookie.slice('ipolens_session='.length);

    const sessionsInDb = await dbHandle
      .select()
      .from(schema.sessionsTable)
      .where(eq(schema.sessionsTable.id, sessionRowId(sessionToken)));
    expect(sessionsInDb).toHaveLength(1);
    expect(sessionsInDb[0].userId).toBe(signinJson.user.id);

    const meRes = await meGet(
      new NextRequest('http://localhost:3000/api/auth/me', {
        method: 'GET',
        headers: { Cookie: sessionCookie },
      })
    );
    expect(meRes.status).toBe(200);
    const meJson = await meRes.json();
    expect(meJson.user.email).toBe(email);
    expect(meJson.user.panCount).toBe(1);

    // If family_pans count query fails, /api/auth/me must still return the authenticated user with panCount unavailable
    const origSelect = dbHandle.select.bind(dbHandle);
    const panFailDb = Object.assign(Object.create(Object.getPrototypeOf(dbHandle)), dbHandle, {
      select(...args: Parameters<typeof dbHandle.select>) {
        const qb = origSelect(...args);
        const origFrom = qb.from.bind(qb);
        return {
          ...qb,
          from(table: unknown) {
            if (table === schema.familyPansTable) {
              return {
                where: async () => {
                  throw new Error('simulated family_pans query failure');
                },
              };
            }
            return origFrom(table as never);
          },
        };
      },
    });
    setDatabaseForTesting(panFailDb);
    try {
      const mePanErrRes = await meGet(
        new NextRequest('http://localhost:3000/api/auth/me', {
          method: 'GET',
          headers: { Cookie: sessionCookie },
        })
      );
      expect(mePanErrRes.status).toBe(200);
      const mePanErrJson = await mePanErrRes.json();
      expect(mePanErrJson.user.email).toBe(email);
      expect(mePanErrJson.user.panCount).toBeUndefined();

      // countUserPans failure in authStore must also return panCount unavailable without primary-PAN fallback
      const signinPanErrRes = await signinPost(
        new NextRequest('http://localhost:3000/api/auth/signin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.22' },
          body: JSON.stringify({ email, password }),
        })
      );
      expect(signinPanErrRes.status).toBe(200);
      const signinPanErrJson = await signinPanErrRes.json();
      expect(signinPanErrJson.user.panCount).toBeUndefined();
    } finally {
      setDatabaseForTesting(dbHandle);
    }

    // Successful zero count in family_pans preserves the primary-PAN fallback (1)
    await dbHandle.delete(schema.familyPansTable);
    const signinZeroPanRes = await signinPost(
      new NextRequest('http://localhost:3000/api/auth/signin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.23' },
        body: JSON.stringify({ email, password }),
      })
    );
    expect(signinZeroPanRes.status).toBe(200);
    const signinZeroPanJson = await signinZeroPanRes.json();
    expect(signinZeroPanJson.user.panCount).toBe(1);

    const signoutRes = await signoutPost(
      new NextRequest('http://localhost:3000/api/auth/signout', {
        method: 'POST',
        headers: { Cookie: sessionCookie },
      })
    );
    expect(signoutRes.status).toBe(200);

    const sessionsAfterSignout = await dbHandle
      .select()
      .from(schema.sessionsTable)
      .where(eq(schema.sessionsTable.id, sessionRowId(sessionToken)));
    expect(sessionsAfterSignout).toHaveLength(0);

    const meAfterSignout = await meGet(
      new NextRequest('http://localhost:3000/api/auth/me', {
        method: 'GET',
        headers: { Cookie: sessionCookie },
      })
    );
    expect(meAfterSignout.status).toBe(401);
  });

  it('reports Google OAuth configuration status from /api/auth/google/nonce accurately', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;

    const unconfiguredRes = await googleNonceGet();
    expect(unconfiguredRes.status).toBe(200);
    const unconfiguredJson = await unconfiguredRes.json();
    expect(unconfiguredJson.success).toBe(true);
    expect(unconfiguredJson.configured).toBe(false);
    expect(unconfiguredJson.clientId).toBeNull();
    expect(typeof unconfiguredJson.nonce).toBe('string');

    process.env.GOOGLE_CLIENT_ID = '1234567890-testclient.apps.googleusercontent.com';
    const configuredRes = await googleNonceGet();
    expect(configuredRes.status).toBe(200);
    const configuredJson = await configuredRes.json();
    expect(configuredJson.configured).toBe(true);
    expect(configuredJson.clientId).toBe('1234567890-testclient.apps.googleusercontent.com');

    for (const invalidId of [
      '1234567890-testclient.apps.googleusercontent.com.evil.com',
      '1234567890-testclient.apps.googleusercontent.com/extra',
      '.apps.googleusercontent.com',
    ]) {
      process.env.GOOGLE_CLIENT_ID = invalidId;
      const badRes = await googleNonceGet();
      expect(badRes.status).toBe(200);
      const badJson = await badRes.json();
      expect(badJson.configured).toBe(false);
      expect(badJson.clientId).toBeNull();
    }
  });

  it('rejects credential-less Google login, verifies RS256 ID token + nonce, persists user + PAN to DB, and updates avatar on repeat sign-in', async () => {
    const clientId = '999999999-dbtest.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_ID = clientId;

    // 1. Credential-less request must be rejected in all environments
    const bypassAttempt = await googlePost(
      new NextRequest('http://localhost:3000/api/auth/google', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': '203.0.113.30',
        },
        body: JSON.stringify({
          email: 'fake@example.com',
          name: 'Fake User',
        }),
      })
    );
    expect(bypassAttempt.status).toBe(401);

    // 2. Generate ephemeral RSA keypair and stub JWKS fetch
    const kid = `test-kid-${Date.now()}`;
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const publicJwk = {
      ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
      kid,
      alg: 'RS256',
      use: 'sig',
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    );

    // First Google sign-in creates user + encrypted primary PAN in DB
    const nonceRes1 = await googleNonceGet();
    const nonceJson1 = await nonceRes1.json();
    const nonceCookie1 = extractCookieHeader(nonceRes1);

    const nowSec = Math.floor(Date.now() / 1000);
    const email = 'verified.investor@gmail.com';
    const rawPan = 'LMNOP4321Q';

    const idToken1 = signRs256Jwt(
      {
        iss: 'https://accounts.google.com',
        aud: clientId,
        sub: 'google-uid-1001',
        email,
        email_verified: true,
        name: 'Rohan Kulkarni',
        picture: 'https://lh3.googleusercontent.com/a/avatar-v1',
        nonce: nonceJson1.nonce,
        iat: nowSec,
        exp: nowSec + 3600,
      },
      privateKey,
      kid
    );

    const googleRes1 = await googlePost(
      new NextRequest('http://localhost:3000/api/auth/google', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: nonceCookie1,
          'x-forwarded-for': '203.0.113.31',
        },
        body: JSON.stringify({
          credential: idToken1,
          investorCategory: 'sNII',
          primaryPan: rawPan,
        }),
      })
    );

    expect(googleRes1.status).toBe(200);
    const googleJson1 = await googleRes1.json();
    expect(googleJson1.success).toBe(true);
    expect(googleJson1.token).toBeUndefined();
    expect(googleJson1.user.email).toBe(email);
    expect(googleJson1.user.primaryPan).toBe('LMNOP****Q');
    expect(googleJson1.user.avatarUrl).toBe('https://lh3.googleusercontent.com/a/avatar-v1');
    expect(extractSessionCookie(googleRes1)).toMatch(/^ipolens_session=.+/);

    const dbRows1 = await dbHandle
      .select()
      .from(schema.usersTable)
      .where(eq(schema.usersTable.email, email));
    expect(dbRows1).toHaveLength(1);
    const dbPans = await dbHandle
      .select()
      .from(schema.familyPansTable)
      .where(eq(schema.familyPansTable.userId, dbRows1[0].id));
    expect(dbPans).toHaveLength(1);
    expect(dbPans[0].pan).toBe('LMNOP****Q');
    expect(decryptPan(dbPans[0].panEncrypted!)).toBe(rawPan);

    // Repeat Google sign-in after clearing in-memory store updates avatarUrl in DB
    registeredUsersStore.length = 0;
    const nonceRes2 = await googleNonceGet();
    const nonceJson2 = await nonceRes2.json();
    const nonceCookie2 = extractCookieHeader(nonceRes2);

    const idToken2 = signRs256Jwt(
      {
        iss: 'https://accounts.google.com',
        aud: clientId,
        sub: 'google-uid-1001',
        email,
        email_verified: true,
        name: 'Rohan Kulkarni',
        picture: 'https://lh3.googleusercontent.com/a/avatar-v2',
        nonce: nonceJson2.nonce,
        iat: nowSec,
        exp: nowSec + 3600,
      },
      privateKey,
      kid
    );

    const googleRes2 = await googlePost(
      new NextRequest('http://localhost:3000/api/auth/google', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: nonceCookie2,
          'x-forwarded-for': '203.0.113.32',
        },
        body: JSON.stringify({
          credential: idToken2,
        }),
      })
    );

    expect(googleRes2.status).toBe(200);
    const googleJson2 = await googleRes2.json();
    expect(googleJson2.success).toBe(true);
    expect(googleJson2.user.avatarUrl).toBe('https://lh3.googleusercontent.com/a/avatar-v2');

    const dbRows2 = await dbHandle
      .select()
      .from(schema.usersTable)
      .where(eq(schema.usersTable.email, email));
    expect(dbRows2).toHaveLength(1);
    expect(dbRows2[0].avatarUrl).toBe('https://lh3.googleusercontent.com/a/avatar-v2');
  });

  it('keeps slot-scoped nonce cookies isolated when overlapping nonce requests resolve out of order', async () => {
    const clientId = '999999999-dbtest.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_ID = clientId;

    const kid = `test-slot-kid-${Date.now()}`;
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const publicJwk = {
      ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
      kid,
      alg: 'RS256',
      use: 'sig',
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    );

    const reqOlder = new Request('http://localhost:3000/api/auth/google/nonce?slot=olderSlot01');
    const reqNewer = new Request('http://localhost:3000/api/auth/google/nonce?slot=newerSlot02');

    // Simulate newer request settling first, then older request settling afterward
    const resNewer = await googleNonceGet(reqNewer);
    const jsonNewer = await resNewer.json();
    const cookieNewer = extractCookieHeader(resNewer);

    const resOlder = await googleNonceGet(reqOlder);
    const cookieOlder = extractCookieHeader(resOlder);

    expect(cookieNewer).toContain('ipolens_g_nonce_newerSlot02=');
    expect(cookieOlder).toContain('ipolens_g_nonce_olderSlot01=');

    const nowSec = Math.floor(Date.now() / 1000);
    const idToken = signRs256Jwt(
      {
        iss: 'https://accounts.google.com',
        aud: clientId,
        sub: 'google-uid-slot-2',
        email: 'slot.investor@gmail.com',
        email_verified: true,
        name: 'Slot Investor',
        nonce: jsonNewer.nonce,
        iat: nowSec,
        exp: nowSec + 3600,
      },
      privateKey,
      kid
    );

    // Combined cookie jar still preserves newerSlot02 even after olderSlot01 arrived last
    const combinedCookies = `${cookieNewer}; ${cookieOlder}`;
    const verifyRes = await googlePost(
      new NextRequest('http://localhost:3000/api/auth/google', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: combinedCookies,
          'x-forwarded-for': '203.0.113.45',
        },
        body: JSON.stringify({
          credential: idToken,
          nonceSlot: jsonNewer.nonceSlot,
        }),
      })
    );
    expect(verifyRes.status).toBe(200);
    const clearedSetCookie = (verifyRes.headers.getSetCookie?.() ?? []).join('; ');
    expect(clearedSetCookie).toContain('ipolens_g_nonce_newerSlot02=;');
  });

  it('refuses email-only takeover of unlinked password accounts without a matching hd claim, while linking by sub or matching Workspace hd', async () => {
    const clientId = '999999999-dbtest.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_ID = clientId;

    const kid = `test-link-kid-${Date.now()}`;
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const publicJwk = {
      ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
      kid,
      alg: 'RS256',
      use: 'sig',
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    );

    const postGoogleWithClaims = async (claimsOverrides: Record<string, unknown>, ip: string) => {
      const nonceRes = await googleNonceGet();
      const nonceJson = await nonceRes.json();
      const nonceCookie = extractCookieHeader(nonceRes);
      const nowSec = Math.floor(Date.now() / 1000);
      const token = signRs256Jwt(
        {
          iss: 'https://accounts.google.com',
          aud: clientId,
          email_verified: true,
          nonce: nonceJson.nonce,
          iat: nowSec,
          exp: nowSec + 3600,
          ...claimsOverrides,
        },
        privateKey,
        kid
      );
      return googlePost(
        new NextRequest('http://localhost:3000/api/auth/google', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: nonceCookie,
            'x-forwarded-for': ip,
          },
          body: JSON.stringify({ credential: token }),
        })
      );
    };

    // 1. Register two password-only accounts (no linked googleSub)
    const consumerEmail = 'victim.password@gmail.com';
    const workspaceEmail = 'corp.user@acme.com';
    for (const [idx, email] of [consumerEmail, workspaceEmail].entries()) {
      const res = await signupPost(
        new NextRequest('http://localhost:3000/api/auth/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `203.0.113.${60 + idx}` },
          body: JSON.stringify({
            name: 'Password Owner',
            email,
            password: 'StrongPassword#2026',
            investorCategory: 'Retail',
            termsAccepted: true,
          }),
        })
      );
      expect(res.status).toBe(200);
    }

    // 2. Google owns gmail.com mailboxes, so a verified token for one links the unlinked
    //    password account. The (unverified) password is retired and its sessions revoked,
    //    so whoever pre-registered the address cannot keep access.
    const passwordSignin = (ip: string) =>
      signinPost(
        new NextRequest('http://localhost:3000/api/auth/signin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
          body: JSON.stringify({ email: consumerEmail, password: 'StrongPassword#2026' }),
        })
      );
    const preLinkSignin = await passwordSignin('203.0.113.70');
    expect(preLinkSignin.status).toBe(200);
    const preLinkSession = extractSessionCookie(preLinkSignin);
    expect(preLinkSession).toMatch(/^ipolens_session=.+/);

    const consumerLink = await postGoogleWithClaims(
      { sub: 'gmail-owner-sub-1', email: consumerEmail },
      '203.0.113.62'
    );
    expect(consumerLink.status).toBe(200);
    expect(extractSessionCookie(consumerLink)).toMatch(/^ipolens_session=.+/);

    const [consumerRow] = await dbHandle
      .select()
      .from(schema.usersTable)
      .where(eq(schema.usersTable.email, consumerEmail));
    expect(consumerRow.googleSub).toBe('gmail-owner-sub-1');

    const meWithOldSession = await meGet(
      new NextRequest('http://localhost:3000/api/auth/me', {
        method: 'GET',
        headers: { Cookie: preLinkSession },
      })
    );
    expect(meWithOldSession.status).toBe(401);
    expect((await passwordSignin('203.0.113.71')).status).toBe(401);

    // 3. A different Google account cannot take over the now-linked gmail account
    const otherConsumerSub = await postGoogleWithClaims(
      { sub: 'attacker-sub-2', email: consumerEmail, hd: 'gmail.com' },
      '203.0.113.63'
    );
    expect(otherConsumerSub.status).toBe(409);
    expect(extractSessionCookie(otherConsumerSub)).toBe('');

    // 4. Token for corp.user@acme.com without `hd` or with wrong `hd` must NOT log in or link
    const missingHd = await postGoogleWithClaims(
      { sub: 'attacker-sub-3', email: workspaceEmail },
      '203.0.113.64'
    );
    expect(missingHd.status).toBe(409);
    expect(extractSessionCookie(missingHd)).toBe('');

    const wrongHd = await postGoogleWithClaims(
      { sub: 'attacker-sub-4', email: workspaceEmail, hd: 'other.org' },
      '203.0.113.65'
    );
    expect(wrongHd.status).toBe(409);
    expect(extractSessionCookie(wrongHd)).toBe('');

    const [unlinkedRow] = await dbHandle
      .select()
      .from(schema.usersTable)
      .where(eq(schema.usersTable.email, workspaceEmail));
    expect(unlinkedRow.googleSub).toBeNull();

    // 5. Verified Google Workspace token with matching `hd: 'acme.com'` links `googleSub` and creates session
    const validHdRes = await postGoogleWithClaims(
      { sub: 'corp-google-sub-777', email: workspaceEmail, hd: 'acme.com' },
      '203.0.113.66'
    );
    expect(validHdRes.status).toBe(200);
    expect(extractSessionCookie(validHdRes)).toMatch(/^ipolens_session=.+/);

    const [linkedRow] = await dbHandle
      .select()
      .from(schema.usersTable)
      .where(eq(schema.usersTable.email, workspaceEmail));
    expect(linkedRow.googleSub).toBe('corp-google-sub-777');

    // 6. Different Google `sub` cannot overwrite already-linked account even with `hd`
    const differentSubRes = await postGoogleWithClaims(
      { sub: 'other-google-sub-888', email: workspaceEmail, hd: 'acme.com' },
      '203.0.113.67'
    );
    expect(differentSubRes.status).toBe(409);
    expect(extractSessionCookie(differentSubRes)).toBe('');

    // 7. Same linked `sub` authenticates seamlessly even without re-sending `hd`
    const sameSubRes = await postGoogleWithClaims(
      { sub: 'corp-google-sub-777', email: workspaceEmail },
      '203.0.113.68'
    );
    expect(sameSubRes.status).toBe(200);
    expect(extractSessionCookie(sameSubRes)).toMatch(/^ipolens_session=.+/);
  });

  it('resets inMemorySessions when database handles switch so fresh tokens cannot cross handles', async () => {
    const { createSession, validateSession } = await import('@/lib/security/session');
    const { token: tokenA } = await createSession('usr_handle_a', false);
    expect(await validateSession(tokenA)).toBe('usr_handle_a');

    // Switch to a fresh isolated database handle while tokenA is still inside SESSION_RECHECK_MS
    const secondDb = await createTestDatabase();
    try {
      expect(await validateSession(tokenA)).toBeNull();
      const { token: tokenB } = await createSession('usr_handle_b', false);
      expect(await validateSession(tokenB)).toBe('usr_handle_b');

      // Clearing database override must also drop cached DB sessions
      setDatabaseForTesting(null);
      expect(await validateSession(tokenB)).toBeNull();
    } finally {
      setDatabaseForTesting(null);
      await secondDb.close();
      setDatabaseForTesting(dbHandle);
    }
  });

  it('propagates DB session insert failures without caching or issuing a cookie, and signup tells user to sign in', async () => {
    const { createSession } = await import('@/lib/security/session');
    const origInsert = dbHandle.insert.bind(dbHandle);
    const failSessionInsertDb = Object.assign(Object.create(Object.getPrototypeOf(dbHandle)), dbHandle, {
      insert(table: unknown) {
        const builder = origInsert(table as typeof schema.sessionsTable);
        if (table === schema.sessionsTable) {
          return {
            values: async () => {
              throw new Error('simulated user_sessions insert failure');
            },
          };
        }
        return builder;
      },
    });

    setDatabaseForTesting(failSessionInsertDb);
    try {
      await expect(createSession('usr_fail_session', false)).rejects.toThrow(
        'simulated user_sessions insert failure'
      );

      const signupRes = await signupPost(
        new NextRequest('http://localhost:3000/api/auth/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.80' },
          body: JSON.stringify({
            name: 'Post Commit User',
            email: 'postcommit.user@example.com',
            password: 'StrongPassword#2026',
            termsAccepted: true,
          }),
        })
      );
      expect(signupRes.status).toBe(503);
      expect(extractSessionCookie(signupRes)).toBe('');
      const signupJson = await signupRes.json();
      expect(signupJson.success).toBe(false);
      expect(signupJson.error).toMatch(/sign in/i);

      // Verify user row really committed to Postgres despite session insert failing
      const committed = await dbHandle
        .select()
        .from(schema.usersTable)
        .where(eq(schema.usersTable.email, 'postcommit.user@example.com'));
      expect(committed).toHaveLength(1);
    } finally {
      setDatabaseForTesting(dbHandle);
    }
  });

  it('rolls back the account insert if persistPrimaryPanProfile fails so signup can be retried, and commits without PAN', async () => {
    const origTransaction = dbHandle.transaction.bind(dbHandle);
    const failPanTxDb = Object.assign(Object.create(Object.getPrototypeOf(dbHandle)), dbHandle, {
      transaction(callback: (tx: unknown) => Promise<unknown>, config?: unknown) {
        return origTransaction(async (tx) => {
          const origTxInsert = tx.insert.bind(tx);
          const wrappedTx = Object.assign(Object.create(Object.getPrototypeOf(tx)), tx, {
            insert(table: unknown) {
              if (table === schema.familyPansTable) {
                return {
                  values: async () => {
                    throw new Error('simulated family_pans insert failure');
                  },
                };
              }
              return origTxInsert(table as typeof schema.usersTable);
            },
          });
          return callback(wrappedTx);
        }, config as never);
      },
    });

    const email = 'tx.rollback.pan@example.com';
    const pan = 'ABCDE1234F';
    setDatabaseForTesting(failPanTxDb);
    try {
      const failedRes = await signupPost(
        new NextRequest('http://localhost:3000/api/auth/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.81' },
          body: JSON.stringify({
            name: 'Rollback User',
            email,
            password: 'StrongPassword#2026',
            primaryPan: pan,
            termsAccepted: true,
          }),
        })
      );
      expect(failedRes.status).toBe(500);
      expect(extractSessionCookie(failedRes)).toBe('');

      // Account row must have been rolled back so retry does not fail with 409.
      const afterRollback = await dbHandle
        .select()
        .from(schema.usersTable)
        .where(eq(schema.usersTable.email, email));
      expect(afterRollback).toHaveLength(0);
    } finally {
      setDatabaseForTesting(dbHandle);
    }

    // Retry with working DB succeeds and creates both user + primary PAN profile.
    const retryRes = await signupPost(
      new NextRequest('http://localhost:3000/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.82' },
        body: JSON.stringify({
          name: 'Rollback User',
          email,
          password: 'StrongPassword#2026',
          primaryPan: pan,
          termsAccepted: true,
        }),
      })
    );
    expect(retryRes.status).toBe(200);
    const retryJson = await retryRes.json();
    expect(retryJson.success).toBe(true);
    expect(retryJson.user.panCount).toBe(1);

    // Signup without a PAN commits the account row with zero family PAN rows.
    const noPanEmail = 'tx.nopan@example.com';
    const noPanRes = await signupPost(
      new NextRequest('http://localhost:3000/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.83' },
        body: JSON.stringify({
          name: 'No Pan User',
          email: noPanEmail,
          password: 'StrongPassword#2026',
          termsAccepted: true,
        }),
      })
    );
    expect(noPanRes.status).toBe(200);
    const [noPanUser] = await dbHandle
      .select()
      .from(schema.usersTable)
      .where(eq(schema.usersTable.email, noPanEmail));
    expect(noPanUser).toBeDefined();
    const noPanRows = await dbHandle
      .select()
      .from(schema.familyPansTable)
      .where(eq(schema.familyPansTable.userId, noPanUser.id));
    expect(noPanRows).toHaveLength(0);
  });
});
