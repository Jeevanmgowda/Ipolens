import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { globalMemoryFallback } from '@/lib/redis';
import { AllotmentGatewayService, autoApplicationId } from '@/lib/services/allotment/engine/gateway';
import { notifyAllotmentOutcome, type ChannelSenders } from '@/lib/services/notification.service';
import { PnLCalculationService } from '@/lib/services/pnl.service';
import type { AdapterOutcome, RegistrarAdapter } from '@/lib/services/allotment/engine/types';
import { createTestDatabase } from './helpers/testDb';
import { seedUser, seedIpo, seedApplication, seedPan } from './helpers/seed';

const NOW = () => new Date('2026-11-05T06:00:00Z'); // after the allotment date

function fakeAdapter(byPan: Record<string, AdapterOutcome>) {
  const calls: string[] = [];
  const adapter: RegistrarAdapter = {
    slug: 'linkintime',
    async checkStatus(_c, pan) {
      calls.push(pan);
      return byPan[pan] ?? { status: 'MANUAL_VERIFICATION_REQUIRED', errorCode: 'HTTP_ERROR', message: 'down' };
    },
  };
  return { adapter, calls };
}

const gatewayWith = (adapter: RegistrarAdapter, directQuery = true) =>
  new AllotmentGatewayService({ adapters: { linkintime: adapter }, redis: globalMemoryFallback as never, directQuery, now: NOW });

describe('AllotmentGatewayService.verifyApplication', () => {
  let close: () => Promise<void>;
  let userId: string;
  beforeEach(async () => {
    ({ close } = await createTestDatabase());
    globalMemoryFallback.flushall();
    userId = (await seedUser()).id;
    await seedIpo();
  });
  afterEach(async () => close());

  it('persists a final ALLOTTED result exactly once and syncs P&L', async () => {
    await seedApplication(userId, { id: 'app1', pan: 'ABCDE1234F' });
    const { adapter } = fakeAdapter({ ABCDE1234F: { status: 'ALLOTTED', sharesAllotted: 150, message: 'ok' } });
    const pnl = vi.spyOn(PnLCalculationService, 'syncUserPnL');
    const gw = gatewayWith(adapter);

    const first = await gw.verifyApplication('app1');
    expect(first.status).toBe('ALLOTTED');
    expect(first.transitioned).toBe(true);
    expect(first.panNumber).toBe('ABCDE****F');
    expect(first.refundAmount).toBe(0);
    expect(pnl).toHaveBeenCalledTimes(1);

    const [row] = await getDb().select().from(schema.ipoApplicationsTable).where(eq(schema.ipoApplicationsTable.id, 'app1'));
    expect(row.allotmentStatus).toBe('ALLOTTED');
    expect(row.allottedShares).toBe(150);
    expect(row.attemptCount).toBe(1);

    const second = await gw.verifyApplication('app1');
    expect(second.transitioned).toBe(false);
    expect(second.source).toBe('database');
    expect(pnl).toHaveBeenCalledTimes(1);

    const journal = await getDb().select().from(schema.portfolioPnlJournalTable);
    expect(journal).toHaveLength(1);
    const holdings = await getDb().select().from(schema.portfolioHoldingsTable);
    expect(Number(holdings[0].quantity)).toBe(150);
    expect(holdings[0].isIpoAllotment).toBe(true);
    pnl.mockRestore();
  });

  it('serves a cached final outcome without calling the registrar', async () => {
    await seedApplication(userId, { id: 'app1', pan: 'ABCDE1234F' });
    const { adapter, calls } = fakeAdapter({ ABCDE1234F: { status: 'NOT_ALLOTTED', sharesAllotted: 0, message: 'no' } });
    const gw = gatewayWith(adapter);
    await gw.checkPan('TESTIPO', 'ABCDE1234F');
    expect(calls).toHaveLength(1);
    const r = await gw.verifyApplication('app1');
    expect(r.source).toBe('cache');
    expect(r.status).toBe('NOT_ALLOTTED');
    expect(calls).toHaveLength(1);
  });

  it('never caches or persists PENDING / MANUAL outcomes', async () => {
    await seedApplication(userId, { id: 'app1', pan: 'ABCDE1234F' });
    const { adapter, calls } = fakeAdapter({});
    const gw = gatewayWith(adapter);
    const r1 = await gw.verifyApplication('app1');
    expect(r1.status).toBe('MANUAL_VERIFICATION_REQUIRED');
    expect(r1.fallbackUrl).toMatch(/mpms\.mufg\.com/);
    await gw.verifyApplication('app1');
    expect(calls).toHaveLength(2); // retried, not cached
    const [row] = await getDb().select().from(schema.ipoApplicationsTable);
    expect(row.allotmentStatus).toBe('PENDING');
    expect(row.attemptCount).toBe(2);
    expect(row.lastErrorCode).toBe('HTTP_ERROR');
  });

  it('returns PENDING while another check holds the lock', async () => {
    await seedApplication(userId, { id: 'app1', pan: 'ABCDE1234F' });
    const { hashPanForLookup: hashPan } = await import('@/lib/security/panEncryption');
    await globalMemoryFallback.set(`allotment:lock:TESTIPO:${hashPan('ABCDE1234F')}`, '1', 'PX', 30000);
    const { adapter, calls } = fakeAdapter({ ABCDE1234F: { status: 'ALLOTTED', sharesAllotted: 150, message: 'ok' } });
    const r = await gatewayWith(adapter).verifyApplication('app1');
    expect(r.status).toBe('PENDING');
    expect(r.errorCode).toBe('LOCKED');
    expect(calls).toHaveLength(0);
  });

  it('uses the deep link when direct querying is disabled (Path B)', async () => {
    await seedApplication(userId, { id: 'app1', pan: 'ABCDE1234F' });
    const { adapter, calls } = fakeAdapter({ ABCDE1234F: { status: 'ALLOTTED', sharesAllotted: 150, message: 'ok' } });
    const r = await gatewayWith(adapter, false).verifyApplication('app1');
    expect(r.status).toBe('MANUAL_VERIFICATION_REQUIRED');
    expect(r.errorCode).toBe('DIRECT_QUERY_DISABLED');
    expect(calls).toHaveLength(0);
  });

  it('does not query before the allotment date', async () => {
    await seedApplication(userId, { id: 'app1', pan: 'ABCDE1234F' });
    const { adapter, calls } = fakeAdapter({});
    const early = new AllotmentGatewayService({ adapters: { linkintime: adapter }, redis: globalMemoryFallback as never, directQuery: true, now: () => new Date('2026-11-02T06:00:00Z') });
    const r = await early.verifyApplication('app1');
    expect(r.status).toBe('PENDING');
    expect(r.errorCode).toBe('NOT_PUBLISHED');
    expect(calls).toHaveLength(0);
  });

  it('opens the circuit breaker after repeated registrar failures', async () => {
    await seedApplication(userId, { id: 'app1', pan: 'ABCDE1234F' });
    const { adapter, calls } = fakeAdapter({});
    const gw = gatewayWith(adapter);
    for (let i = 0; i < 5; i++) await gw.verifyApplication('app1');
    expect(calls).toHaveLength(5);
    const r = await gw.verifyApplication('app1');
    expect(r.errorCode).toBe('CIRCUIT_OPEN');
    expect(calls).toHaveLength(5);
  });

  it('rejects applications owned by another user (404)', async () => {
    await seedApplication(userId, { id: 'app1', pan: 'ABCDE1234F' });
    const { adapter } = fakeAdapter({});
    await expect(gatewayWith(adapter).verifyApplication('app1', { userId: 'someone_else' })).rejects.toThrow('Application not found');
  });
});

describe('Allotment notifications', () => {
  let close: () => Promise<void>;
  let userId: string;
  beforeEach(async () => {
    ({ close } = await createTestDatabase());
    globalMemoryFallback.flushall();
    userId = (await seedUser()).id;
    await seedIpo();
  });
  afterEach(async () => close());

  it('sends each outcome once per channel and isolates channel failures', async () => {
    await seedApplication(userId, { id: 'a1', pan: 'AAAAA1111A' });
    await getDb().insert(schema.pushSubscriptionsTable).values([
      { userId, endpoint: 'https://push.example/expired', p256dh: 'k'.repeat(20), auth: 'a'.repeat(8) },
      { userId, endpoint: 'https://push.example/ok', p256dh: 'k'.repeat(20), auth: 'a'.repeat(8) },
    ]);
    let pushDown = true;
    const senders: ChannelSenders = {
      webPush: vi.fn(async (sub) => {
        if (sub.endpoint.endsWith('expired')) throw Object.assign(new Error('gone'), { statusCode: 410 });
        if (pushDown) throw new Error('push service down');
      }),
    };
    const notice = {
      applicationId: 'a1',
      userId,
      outcome: 'ALLOTTED' as const,
      symbol: 'TESTIPO',
      companyName: 'Test IPO Limited',
      holderName: 'Member',
      panMasked: 'AAAAA****A',
      sharesAllotted: 150,
      refundAmount: 0,
    };
    // A push failure does not stop the in-app alert.
    const first = await notifyAllotmentOutcome(notice, senders);
    expect(first).toEqual({ IN_APP: 'SENT', WEB_PUSH: 'FAILED' });

    // The failed push is retried; the delivered in-app alert is not re-sent.
    pushDown = false;
    const second = await notifyAllotmentOutcome(notice, senders);
    expect(second).toEqual({ IN_APP: 'DUPLICATE', WEB_PUSH: 'SENT' });
    // Expired subscription removed.
    const subs = await getDb().select().from(schema.pushSubscriptionsTable);
    expect(subs.map((s) => s.endpoint)).toEqual(['https://push.example/ok']);

    expect(await notifyAllotmentOutcome(notice, senders)).toEqual({ IN_APP: 'DUPLICATE', WEB_PUSH: 'DUPLICATE' });
    expect(await getDb().select().from(schema.notificationsTable)).toHaveLength(1);
  });
});

describe('registrar safety rules', () => {
  let close: () => Promise<void>;
  let userId: string;
  beforeEach(async () => {
    ({ close } = await createTestDatabase());
    globalMemoryFallback.flushall();
    userId = (await seedUser()).id;
  });
  afterEach(async () => close());

  it('never closes a recorded bid on a "no record" answer, and does not cache it', async () => {
    await seedIpo();
    await seedApplication(userId, { id: 'app1', pan: 'AAAAA1111A' });
    const { adapter, calls } = fakeAdapter({
      AAAAA1111A: { status: 'NOT_ALLOTTED', errorCode: 'NO_APPLICATION', sharesAllotted: 0, message: 'none' },
    });
    const gw = gatewayWith(adapter);
    const r = await gw.verifyApplication('app1');
    expect(r.status).toBe('PENDING');
    expect(r.errorCode).toBe('NO_APPLICATION');
    expect(r.transitioned).toBe(false);
    const [row] = await getDb().select().from(schema.ipoApplicationsTable).where(eq(schema.ipoApplicationsTable.id, 'app1'));
    expect(row.allotmentStatus).toBe('PENDING');
    expect(row.lastErrorCode).toBe('NO_APPLICATION');
    await gw.verifyApplication('app1');
    expect(calls).toHaveLength(2); // asked again, not served from cache
  });

  it('keeps Bigshare on the registrar link even with direct queries on', async () => {
    await seedIpo({ registrar: 'Bigshare Services Pvt.Ltd.', registrarSlug: 'bigshare' });
    await seedApplication(userId, { id: 'app1', pan: 'AAAAA1111A' });
    const calls: string[] = [];
    const adapter: RegistrarAdapter = {
      slug: 'bigshare',
      async checkStatus(_c, pan) {
        calls.push(pan);
        return { status: 'ALLOTTED', sharesAllotted: 150, message: 'ok' };
      },
    };
    const gw = new AllotmentGatewayService({ adapters: { bigshare: adapter }, redis: globalMemoryFallback as never, directQuery: true, now: NOW });
    expect(gw.canQuery('bigshare')).toBe(false);
    expect(gw.canQuery('linkintime')).toBe(true);
    const r = await gw.verifyApplication('app1');
    expect(r.status).toBe('MANUAL_VERIFICATION_REQUIRED');
    expect(calls).toHaveLength(0);
  });
});

describe('AllotmentGatewayService.checkSavedPan', () => {
  let close: () => Promise<void>;
  let userId: string;
  beforeEach(async () => {
    ({ close } = await createTestDatabase());
    globalMemoryFallback.flushall();
    userId = (await seedUser()).id;
    await seedIpo();
  });
  afterEach(async () => close());

  it('records the application once when a saved PAN with no recorded bid was allotted', async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A', name: 'Spouse', relationship: 'Spouse' });
    const { adapter, calls } = fakeAdapter({ AAAAA1111A: { status: 'ALLOTTED', sharesAllotted: 150, sharesApplied: 300, message: 'ok' } });
    const pnl = vi.spyOn(PnLCalculationService, 'syncUserPnL');
    const gw = gatewayWith(adapter);

    const r = await gw.checkSavedPan(userId, 'p1', 'testipo');
    expect(r.outcome).toBe('ALLOTTED');
    expect(r.created).toBe(true);
    expect(r.transitioned).toBe(true);
    expect(r.panNumber).toBe('AAAAA****A');
    expect(r.refundAmount).toBe(15000); // 300 applied at 100, 150 allotted
    expect(pnl).toHaveBeenCalledWith(userId);

    const apps = await getDb().select().from(schema.ipoApplicationsTable);
    expect(apps).toHaveLength(1);
    expect(apps[0]).toMatchObject({
      id: autoApplicationId(userId, 'p1', 'TESTIPO'),
      ipoSymbol: 'TESTIPO',
      panId: 'p1',
      holderName: 'Spouse',
      relationship: 'Spouse',
      shares: 300,
      lots: 2,
      allotmentStatus: 'ALLOTTED',
      allottedShares: 150,
      status: 'Allotted',
    });

    // A second check goes through the recorded application and changes nothing.
    const again = await gw.checkSavedPan(userId, 'p1', 'TESTIPO');
    expect(again.created).toBe(false);
    expect(again.transitioned).toBe(false);
    expect(again.source).toBe('database');
    expect(calls).toHaveLength(1);
    expect(await getDb().select().from(schema.ipoApplicationsTable)).toHaveLength(1);
  });

  it('reports NO_APPLICATION without recording anything', async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    const { adapter } = fakeAdapter({
      AAAAA1111A: { status: 'NOT_ALLOTTED', errorCode: 'NO_APPLICATION', sharesAllotted: 0, message: 'none' },
    });
    const r = await gatewayWith(adapter).checkSavedPan(userId, 'p1', 'TESTIPO');
    expect(r.outcome).toBe('NO_APPLICATION');
    expect(r.created).toBe(false);
    expect(await getDb().select().from(schema.ipoApplicationsTable)).toHaveLength(0);
  });

  it('records a NOT_ALLOTTED result as an application with the full amount refunded', async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    const { adapter } = fakeAdapter({ AAAAA1111A: { status: 'NOT_ALLOTTED', sharesAllotted: 0, sharesApplied: 150, message: 'no' } });
    const r = await gatewayWith(adapter).checkSavedPan(userId, 'p1', 'TESTIPO');
    expect(r.outcome).toBe('NOT_ALLOTTED');
    expect(r.created).toBe(true);
    expect(r.refundAmount).toBe(15000);
    const [app] = await getDb().select().from(schema.ipoApplicationsTable);
    expect(app.allotmentStatus).toBe('NOT_ALLOTTED');
  });

  it('verifies an already recorded bid through verifyApplication', async () => {
    const { panId } = await seedApplication(userId, { id: 'app1', pan: 'AAAAA1111A' });
    const { adapter } = fakeAdapter({ AAAAA1111A: { status: 'ALLOTTED', sharesAllotted: 150, message: 'ok' } });
    const r = await gatewayWith(adapter).checkSavedPan(userId, panId, 'TESTIPO');
    expect(r.applicationId).toBe('app1');
    expect(r.transitioned).toBe(true);
    expect(r.created).toBe(false);
    expect(await getDb().select().from(schema.ipoApplicationsTable)).toHaveLength(1);
  });

  it('leaves the result open when the registrar cannot be read', async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    const { adapter } = fakeAdapter({});
    const r = await gatewayWith(adapter).checkSavedPan(userId, 'p1', 'TESTIPO');
    expect(r.outcome).toBe('MANUAL_VERIFICATION_REQUIRED');
    expect(await getDb().select().from(schema.ipoApplicationsTable)).toHaveLength(0);
  });

  it("rejects another user's PAN", async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    const { adapter, calls } = fakeAdapter({});
    await expect(gatewayWith(adapter).checkSavedPan('someone_else', 'p1', 'TESTIPO')).rejects.toThrow('PAN profile not found');
    expect(calls).toHaveLength(0);
  });
});
