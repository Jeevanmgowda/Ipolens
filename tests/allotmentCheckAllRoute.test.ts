import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getDb, schema } from '@/db';
import { globalMemoryFallback } from '@/lib/redis';
import { POST } from '@/app/api/allotment/check-all/route';
import { createTestDatabase } from './helpers/testDb';
import { seedUser, seedIpo, seedApplication, seedPan } from './helpers/seed';
import { linkintimeAllotted, linkintimeNotAllotted, mufgNoRecord, mufgToken } from './fixtures/registrars';

const FULL_PAN = /[A-Z]{5}[0-9]{4}[A-Z]/;

describe('POST /api/allotment/check-all', () => {
  let close: () => Promise<void>;
  let userId: string;
  let cookie: string;
  let n = 0;
  const registrar = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith('/generateToken')) return Response.json(mufgToken);
    const { PAN } = JSON.parse(String(init?.body)) as { PAN: string };
    return Response.json(PAN === 'AAAAA1111A' ? linkintimeAllotted : PAN === 'BBBBB2222B' ? linkintimeNotAllotted : mufgNoRecord);
  });

  beforeEach(async () => {
    ({ close } = await createTestDatabase());
    globalMemoryFallback.flushall();
    ({ id: userId, cookie } = await seedUser(`usr_all_${++n}`)); // own id per test: rate limits are kept per user
    await seedIpo({ allotmentDate: '2026-11-04' });
    vi.useFakeTimers({ now: new Date('2026-11-05T06:00:00Z'), toFake: ['Date'] });
    vi.stubEnv('REGISTRAR_DIRECT_QUERY', 'true');
    vi.stubGlobal('fetch', registrar);
    registrar.mockClear();
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await close();
  });

  const call = (body: unknown, withCookie = true) =>
    POST(
      new Request('http://localhost/api/allotment/check-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(withCookie ? { cookie } : {}) },
        body: JSON.stringify(body),
      })
    );

  it('returns every family PAN with its registrar result, and never a full PAN', async () => {
    await seedApplication(userId, { id: 'a1', pan: 'AAAAA1111A', name: 'Ravi' });
    await seedPan(userId, { id: 'p2', pan: 'BBBBB2222B', name: 'Meena' });
    await seedPan(userId, { id: 'p3', pan: 'CCCCC3333C', name: 'Suresh' });
    const res = await call({ symbol: 'testipo' });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(FULL_PAN);
    const { data } = JSON.parse(text);
    expect(data).toMatchObject({ checked: 3, finals: 2, remaining: 0 });
    const byName = Object.fromEntries(data.savedPans.pans.map((p: { holderName: string }) => [p.holderName, p]));
    expect(byName.Ravi).toMatchObject({ outcome: 'ALLOTTED', sharesAllotted: 78 });
    expect(byName.Meena).toMatchObject({ outcome: 'NOT_ALLOTTED' });
    expect(['NO_RECORD', 'NO_APPLICATION']).toContain(byName.Suresh.outcome);
  });

  it('refuses signed-out, malformed and unknown-IPO requests without asking the registrar', async () => {
    expect((await call({ symbol: 'TESTIPO' }, false)).status).toBe(401);
    expect((await call({ symbol: 'bad symbol!' })).status).toBe(400);
    expect((await call({ symbol: 'NOSUCH' })).status).toBe(404);
    expect(registrar).not.toHaveBeenCalled();
  });

  it('answers 409 before the allotment date, when look-ups are off, and for registrars that cannot be checked', async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    await getDb().update(schema.iposTable).set({ allotmentDate: '2026-11-06' });
    expect((await call({ symbol: 'TESTIPO' })).status).toBe(409);
    await getDb().update(schema.iposTable).set({ allotmentDate: '2026-11-04' });
    vi.stubEnv('REGISTRAR_DIRECT_QUERY', 'false');
    expect((await call({ symbol: 'TESTIPO' })).status).toBe(409);
    vi.stubEnv('REGISTRAR_DIRECT_QUERY', 'true');
    await getDb().update(schema.iposTable).set({ registrar: 'Bigshare Services', registrarSlug: 'bigshare' });
    expect((await call({ symbol: 'TESTIPO' })).status).toBe(409);
    expect(registrar).not.toHaveBeenCalled();
  });

  it('is rate limited', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await call({ symbol: 'TESTIPO' })).status);
    expect(statuses.slice(0, 10)).not.toContain(429);
    expect(statuses[10]).toBe(429);
  });
});
