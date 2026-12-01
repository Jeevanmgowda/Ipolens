import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getDb, schema } from '@/db';
import { globalMemoryFallback } from '@/lib/redis';
import { AllotmentGatewayService } from '@/lib/services/allotment/engine/gateway';
import { announceAllotmentOut, announcementKey, runAllotmentCycle, selectDueApplications } from '@/lib/services/allotment/engine/jobs';
import { followIpo } from '@/lib/services/allotment/engine/notes';
import { getRegistrarHealth, recordRegistrarHealth } from '@/lib/services/allotment/engine/health';
import type { AdapterOutcome, RegistrarAdapter } from '@/lib/services/allotment/engine/types';
import { isAllotmentPublished, isInAllotmentWindow, todayInIst } from '@/lib/allotmentWindow';
import { effectiveRegistrarSlug } from '@/lib/registrars';
import { isCronRequest } from '@/lib/security/cronAuth';
import { createTestDatabase } from './helpers/testDb';
import { seedUser, seedIpo, seedApplication } from './helpers/seed';

const NOW = new Date('2026-11-05T06:00:00Z'); // the day after the seeded allotment date

function gatewayReturning(byPan: Record<string, AdapterOutcome>) {
  const adapter: RegistrarAdapter = {
    slug: 'linkintime',
    async checkStatus(_c, pan) {
      return byPan[pan] ?? { status: 'MANUAL_VERIFICATION_REQUIRED', errorCode: 'HTTP_ERROR', message: 'down' };
    },
  };
  return new AllotmentGatewayService({ adapters: { linkintime: adapter }, redis: globalMemoryFallback as never, directQuery: true, now: () => NOW });
}

describe('allotment cron jobs', () => {
  let close: () => Promise<void>;
  let userId: string;
  beforeEach(async () => {
    ({ close } = await createTestDatabase());
    globalMemoryFallback.flushall();
    userId = (await seedUser()).id;
    await seedIpo();
  });
  afterEach(async () => close());

  it('selects only pending applications whose allotment date has passed', async () => {
    await seedApplication(userId, { id: 'a1', pan: 'AAAAA1111A' });
    expect((await selectDueApplications(50, NOW)).map((r) => r.id)).toEqual(['a1']);
    expect(await selectDueApplications(50, new Date('2026-11-02T06:00:00Z'))).toHaveLength(0);
  });

  it('announces "allotment out" once per user and IPO, with the registrar link', async () => {
    await seedApplication(userId, { id: 'a1', pan: 'AAAAA1111A' });
    await seedApplication(userId, { id: 'a2', pan: 'BBBBB2222B' });
    expect(await announceAllotmentOut(NOW)).toBe(1);
    expect(await announceAllotmentOut(NOW)).toBe(0); // deduplicated by notification_log
    const notes = await getDb().select().from(schema.notificationsTable);
    expect(notes).toHaveLength(1);
    expect(notes[0].type).toBe('ALLOTMENT_OUT');
    expect(notes[0].message).toContain('mpms.mufg.com');
    expect(notes[0].message).toContain('2 applications');
    expect(notes[0].metadata).toMatchObject({ url: '/allotment/TESTIPO', registrarUrl: expect.stringMatching(/^https:\/\//) });
    // Not announced more than two days after the allotment date.
    await getDb().delete(schema.notificationLogTable);
    expect(await announceAllotmentOut(new Date('2026-11-10T06:00:00Z'))).toBe(0);
  });

  it('alerts users who follow an IPO, from 10:00 IST on the allotment date', async () => {
    await followIpo(userId, 'testipo');
    // 2026-11-04 03:00 UTC = 08:30 IST on the allotment date: too early.
    expect(await announceAllotmentOut(new Date('2026-11-04T03:00:00Z'))).toBe(0);
    // 05:00 UTC = 10:30 IST.
    expect(await announceAllotmentOut(new Date('2026-11-04T05:00:00Z'))).toBe(1);
    const [note] = await getDb().select().from(schema.notificationsTable);
    expect(note.title).toBe('Allotment out today: Test IPO Limited');
    expect(note.message).not.toContain('application');
    expect(announcementKey(userId, 'TESTIPO').length).toBeLessThanOrEqual(64);
  });

  it('runs a cycle: final results persisted and notified, failures left pending', async () => {
    await seedApplication(userId, { id: 'a1', pan: 'AAAAA1111A' });
    await seedApplication(userId, { id: 'a2', pan: 'BBBBB2222B' });
    const gateway = gatewayReturning({ AAAAA1111A: { status: 'ALLOTTED', sharesAllotted: 150, message: 'ok' } });
    const r = await runAllotmentCycle({ limit: 10, now: NOW, gateway });
    expect(r.checked).toBe(2);
    expect(r.finals).toBe(1);
    expect(r.manual).toBe(1);
    const due = await selectDueApplications(50, NOW);
    expect(due.map((d) => d.id)).toEqual(['a2']);
  });
});

describe('registrar health', () => {
  beforeEach(() => globalMemoryFallback.flushall());

  it('aggregates success rate and latency per registrar', async () => {
    const redis = globalMemoryFallback as never;
    await recordRegistrarHealth('kfintech', 'success', 400, undefined, NOW, redis);
    await recordRegistrarHealth('kfintech', 'failure', 1200, 'HTTP_ERROR', NOW, redis);
    await recordRegistrarHealth('kfintech', 'skipped', 0, 'DIRECT_QUERY_DISABLED', NOW, redis);
    const rows = await getRegistrarHealth(7, NOW, redis);
    const kf = rows.find((r) => r.slug === 'kfintech')!;
    expect(kf).toMatchObject({ lookups: 3, success: 1, failure: 1, skipped: 1, successRate: 50, avgLatencyMs: 800, lastErrorCode: 'HTTP_ERROR' });
  });
});

describe('allotment window and registrar helpers', () => {
  const ipo = { closeDate: '2026-11-03', allotmentDate: '2026-11-04', listingDate: '2026-11-06' };
  it('is live from the day after close until 10 days after listing', () => {
    expect(isInAllotmentWindow(ipo, '2026-11-03')).toBe(false);
    expect(isInAllotmentWindow(ipo, '2026-11-04')).toBe(true);
    expect(isInAllotmentWindow(ipo, '2026-11-16')).toBe(true);
    expect(isInAllotmentWindow(ipo, '2026-11-17')).toBe(false);
  });
  it('treats placeholder dates as unknown', () => {
    expect(isInAllotmentWindow({ closeDate: 'TBD', allotmentDate: 'TBD', listingDate: null }, '2026-11-04')).toBe(false);
    expect(isAllotmentPublished({ allotmentDate: 'TBD' }, '2026-11-04')).toBe(false);
    expect(isAllotmentPublished(ipo, '2026-11-04')).toBe(true);
  });
  it('computes the IST date', () => {
    expect(todayInIst(new Date('2026-11-04T20:00:00Z'))).toBe('2026-11-05');
  });
  it('re-resolves "other" registrars from the name', () => {
    expect(effectiveRegistrarSlug('other', 'MAS Services Limited')).toBe('mas');
    expect(effectiveRegistrarSlug('kfintech', 'whatever')).toBe('kfintech');
    expect(effectiveRegistrarSlug(null, 'Mudra RTA Ventures')).toBe('mudra');
  });
});

describe('cron auth', () => {
  const req = (auth?: string) => new Request('http://localhost/api/cron/allotment', { headers: auth ? { authorization: auth } : {} });
  it('accepts only the exact bearer secret', () => {
    expect(isCronRequest(req('Bearer s3cret-value'), 's3cret-value')).toBe(true);
    expect(isCronRequest(req('Bearer wrong'), 's3cret-value')).toBe(false);
    expect(isCronRequest(req(), 's3cret-value')).toBe(false);
    expect(isCronRequest(req('Bearer '), undefined)).toBe(false);
  });
});
