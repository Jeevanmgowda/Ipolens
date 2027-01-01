import { eq } from 'drizzle-orm';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getDb, schema } from '@/db';
import { globalMemoryFallback } from '@/lib/redis';
import { AllotmentGatewayService } from '@/lib/services/allotment/engine/gateway';
import {
  announceAllotmentOut,
  announcementKey,
  checkAllSavedPans,
  linkLiveKey,
  runAllotmentCycle,
  scanSavedPans,
  selectDueApplications,
  watchAllotmentLinks,
} from '@/lib/services/allotment/engine/jobs';
import { notifyAllotmentOutcome, type ChannelSenders } from '@/lib/services/notification.service';
import { followIpo } from '@/lib/services/allotment/engine/notes';
import { getRegistrarHealth, recordRegistrarHealth } from '@/lib/services/allotment/engine/health';
import { hashPan, lockKey } from '@/lib/services/allotment/engine/helpers';
import type { AdapterOutcome, RegistrarAdapter } from '@/lib/services/allotment/engine/types';
import { allotmentPhase, canStillAlert, isAllotmentPublished, isInAllotmentWindow, todayInIst } from '@/lib/allotmentWindow';
import { effectiveRegistrarSlug } from '@/lib/registrars';
import { isCronRequest } from '@/lib/security/cronAuth';
import { createTestDatabase } from './helpers/testDb';
import { seedUser, seedIpo, seedApplication, seedPan } from './helpers/seed';

const NOW = new Date('2026-11-05T06:00:00Z'); // the day after the seeded allotment date

function gatewayReturning(byPan: Record<string, AdapterOutcome>, opts: { now?: Date; directQuery?: boolean; calls?: string[] } = {}) {
  const adapter: RegistrarAdapter = {
    slug: 'linkintime',
    async checkStatus(_c, pan) {
      opts.calls?.push(pan);
      return byPan[pan] ?? { status: 'MANUAL_VERIFICATION_REQUIRED', errorCode: 'HTTP_ERROR', message: 'down' };
    },
  };
  return new AllotmentGatewayService({
    adapters: { linkintime: adapter },
    redis: globalMemoryFallback as never,
    directQuery: opts.directQuery ?? true,
    now: () => opts.now ?? NOW,
  });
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

  it('waits for the link or 18:00 IST on allotment day before checking recorded bids', async () => {
    await seedApplication(userId, { id: 'a1', pan: 'AAAAA1111A' });
    const noon = new Date('2026-11-04T06:30:00Z'); // 12:00 IST on the allotment date
    const evening = new Date('2026-11-04T12:31:00Z'); // 18:01 IST
    expect(await selectDueApplications(50, noon)).toHaveLength(0);
    expect(await selectDueApplications(50, evening)).toHaveLength(1);
    await getDb().update(schema.iposTable).set({ allotmentLinkLiveAt: noon });
    expect(await selectDueApplications(50, noon)).toHaveLength(1);
  });

  it('spaces out retries after 20 attempts and stops at 40', async () => {
    await seedApplication(userId, { id: 'a1', pan: 'AAAAA1111A' });
    const attempted = (attemptCount: number, minutesAgo: number) =>
      getDb().update(schema.ipoApplicationsTable).set({ attemptCount, checkedAt: new Date(NOW.getTime() - minutesAgo * 60_000) });
    await attempted(19, 15);
    expect(await selectDueApplications(50, NOW)).toHaveLength(1);
    await attempted(20, 15);
    expect(await selectDueApplications(50, NOW)).toHaveLength(0);
    await attempted(20, 121);
    expect(await selectDueApplications(50, NOW)).toHaveLength(1);
    await attempted(40, 600);
    expect(await selectDueApplications(50, NOW)).toHaveLength(0);
  });

  it('reports whether registrar look-ups are switched on', async () => {
    const off = await runAllotmentCycle({ now: NOW, gateway: gatewayReturning({}, { directQuery: false }) });
    expect(off.directQueryEnabled).toBe(false);
    const on = await runAllotmentCycle({ now: NOW, gateway: gatewayReturning({}) });
    expect(on.directQueryEnabled).toBe(true);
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
    expect(note.title).toBe('Allotment due today: Test IPO Limited');
    expect(note.metadata).toMatchObject({ phase: 'due' });
    expect(note.message).not.toContain('application');
    expect(announcementKey(userId, 'TESTIPO').length).toBeLessThanOrEqual(64);
  });

  /** A gateway whose MUFG Intime company list shows the IPO only when `listed()` is true. */
  function watchingGateway(listed: () => boolean, now: Date) {
    let calls = 0;
    const adapter: RegistrarAdapter = {
      slug: 'linkintime',
      async checkStatus() {
        return { status: 'MANUAL_VERIFICATION_REQUIRED', errorCode: 'HTTP_ERROR', message: 'n/a' };
      },
      async resolveCompanyId(name) {
        calls++;
        return listed() && name === 'Test IPO Limited' ? 'CO9' : null;
      },
    };
    const gateway = new AllotmentGatewayService({ adapters: { linkintime: adapter }, redis: globalMemoryFallback as never, linkWatch: true, now: () => now });
    return { gateway, calls: () => calls };
  }

  it('watches the registrar list and alerts once when the allotment link opens', async () => {
    await followIpo(userId, 'TESTIPO');
    let listed = false;
    // 10:30 IST on the allotment date: link not open yet -> "due today" alert only.
    const t1 = new Date('2026-11-04T05:00:00Z');
    const w1 = watchingGateway(() => listed, t1);
    expect(await watchAllotmentLinks(t1, w1.gateway)).toBe(0);
    expect(w1.calls()).toBe(1);
    expect(await announceAllotmentOut(t1)).toBe(1);

    // 16:30 IST: the registrar lists the IPO -> link-live alert with the time it was seen.
    listed = true;
    const t2 = new Date('2026-11-04T11:00:00Z');
    const w2 = watchingGateway(() => listed, t2);
    expect(await watchAllotmentLinks(t2, w2.gateway)).toBe(1);
    const [ipo] = await getDb().select().from(schema.iposTable);
    expect(ipo.allotmentLinkLiveAt?.toISOString()).toBe(t2.toISOString());
    expect(ipo.registrarCompanyId).toBe('CO1'); // existing id kept
    expect(await announceAllotmentOut(t2)).toBe(1);
    expect(await announceAllotmentOut(t2)).toBe(0); // once only

    // Once live, the list is not polled again.
    const w3 = watchingGateway(() => listed, t2);
    expect(await watchAllotmentLinks(t2, w3.gateway)).toBe(0);
    expect(w3.calls()).toBe(0);

    const notes = await getDb().select().from(schema.notificationsTable).orderBy(schema.notificationsTable.createdAt);
    expect(notes.map((n) => n.title)).toEqual(['Allotment due today: Test IPO Limited', 'Allotment link is live: Test IPO Limited']);
    expect(notes[1].message).toContain('4:30 PM IST');
    expect(notes[1].message).toContain('mpms.mufg.com');
    expect(notes[1].metadata).toMatchObject({ phase: 'link_live', outcome: 'ALLOTMENT_LINK_LIVE' });
    expect(linkLiveKey(userId, 'TESTIPO').length).toBeLessThanOrEqual(64);
  });

  it('skips the morning alert when the link is already open, and does not watch before 10:00 IST', async () => {
    await followIpo(userId, 'TESTIPO');
    const early = new Date('2026-11-04T03:00:00Z'); // 08:30 IST
    const w = watchingGateway(() => true, early);
    expect(await watchAllotmentLinks(early, w.gateway)).toBe(0);
    expect(w.calls()).toBe(0);
    const t = new Date('2026-11-04T05:00:00Z');
    expect(await watchAllotmentLinks(t, watchingGateway(() => true, t).gateway)).toBe(1);
    expect(await announceAllotmentOut(t)).toBe(1);
    const notes = await getDb().select().from(schema.notificationsTable);
    expect(notes.map((n) => n.title)).toEqual(['Allotment link is live: Test IPO Limited']);
  });

  it('sends a "check now" fallback from 18:00 IST when the link was not seen opening', async () => {
    await followIpo(userId, 'TESTIPO');
    expect(await announceAllotmentOut(new Date('2026-11-04T05:00:00Z'))).toBe(1); // 10:30 IST, due today
    expect(await announceAllotmentOut(new Date('2026-11-04T12:00:00Z'))).toBe(0); // 17:30 IST, nothing new
    expect(await announceAllotmentOut(new Date('2026-11-04T12:31:00Z'))).toBe(1); // 18:01 IST
    const notes = await getDb().select().from(schema.notificationsTable).orderBy(schema.notificationsTable.createdAt);
    expect(notes[1].title).toBe('Check allotment now: Test IPO Limited');
    expect(notes[1].metadata).toMatchObject({ phase: 'link_live' });
    // Detection after the fallback does not alert again.
    const t = new Date('2026-11-04T13:00:00Z');
    await watchAllotmentLinks(t, watchingGateway(() => true, t).gateway);
    expect(await announceAllotmentOut(t)).toBe(0);
  });

  it('retries a push alert that was skipped, but never re-sends one that was delivered', async () => {
    const pushed: string[] = [];
    const senders: ChannelSenders = {
      async webPush(_sub, payload) {
        pushed.push(JSON.parse(payload).title);
      },
    };
    const notice = {
      applicationId: linkLiveKey(userId, 'TESTIPO'),
      userId,
      outcome: 'ALLOTMENT_LINK_LIVE' as const,
      symbol: 'TESTIPO',
      companyName: 'Test IPO Limited',
      holderName: '',
      panMasked: '',
      sharesAllotted: 0,
      refundAmount: 0,
    };
    // No push subscription yet -> SKIPPED.
    expect((await notifyAllotmentOutcome(notice, senders)).WEB_PUSH).toBe('SKIPPED');
    await getDb().insert(schema.pushSubscriptionsTable).values({ userId, endpoint: 'https://push.example/1', p256dh: 'k', auth: 'a' });
    const second = await notifyAllotmentOutcome(notice, senders);
    expect(second.WEB_PUSH).toBe('SENT');
    expect(second.IN_APP).toBe('DUPLICATE');
    expect((await notifyAllotmentOutcome(notice, senders)).WEB_PUSH).toBe('DUPLICATE');
    expect(pushed).toEqual(['Check allotment now: Test IPO Limited']);
  });

  it('retries a failed push send at most three times in all', async () => {
    let attempts = 0;
    const senders: ChannelSenders = {
      async webPush() {
        attempts++;
        throw new Error('push service down');
      },
    };
    await getDb().insert(schema.pushSubscriptionsTable).values({ userId, endpoint: 'https://push.example/1', p256dh: 'k', auth: 'a' });
    const notice = {
      applicationId: announcementKey(userId, 'TESTIPO'),
      userId,
      outcome: 'ALLOTMENT_OUT' as const,
      symbol: 'TESTIPO',
      companyName: 'Test IPO Limited',
      holderName: '',
      panMasked: '',
      sharesAllotted: 0,
      refundAmount: 0,
    };
    for (let i = 0; i < 5; i++) await notifyAllotmentOutcome(notice, senders);
    expect(attempts).toBe(3);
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
  it('reports the allotment phase and whether an alert can still go out', () => {
    expect(allotmentPhase({ allotmentDate: null }, '2026-11-04')).toBe('unknown');
    expect(allotmentPhase(ipo, '2026-11-03')).toBe('upcoming');
    expect(allotmentPhase(ipo, '2026-11-04')).toBe('due');
    expect(allotmentPhase(ipo, '2026-11-06')).toBe('due');
    expect(allotmentPhase(ipo, '2026-11-07')).toBe('past');
    expect(allotmentPhase({ ...ipo, linkLiveAt: '2026-11-04T11:00:00Z' }, '2026-11-20')).toBe('live');
    expect(canStillAlert(ipo, '2026-11-06')).toBe(true);
    expect(canStillAlert(ipo, '2026-11-07')).toBe(false);
    expect(canStillAlert({ allotmentDate: 'TBD' }, '2030-01-01')).toBe(true);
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

describe('saved-PAN allotment scan', () => {
  let close: () => Promise<void>;
  let userId: string;
  beforeEach(async () => {
    ({ close } = await createTestDatabase());
    globalMemoryFallback.flushall();
    userId = (await seedUser()).id;
    await optIn(userId);
    await seedIpo(); // allotment date 2026-11-04; NOW is the day after
  });
  afterEach(async () => close());

  const scanRows = () => getDb().select().from(schema.panAllotmentScansTable);
  const optIn = (id: string, on = true) => getDb().update(schema.usersTable).set({ autoAllotmentCheck: on }).where(eq(schema.usersTable.id, id));

  it('looks up every saved PAN once the results are out, records applications and alerts once', async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A', name: 'Self' });
    await seedPan(userId, { id: 'p3', pan: 'CCCCC3333C', name: 'Parent' });
    const calls: string[] = [];
    const gateway = gatewayReturning({ AAAAA1111A: { status: 'ALLOTTED', sharesAllotted: 150, sharesApplied: 150, message: 'ok' } }, { calls });

    const r = await scanSavedPans(NOW, gateway, { jitter: false });
    expect(r).toEqual({ scanned: 2, finals: 1, noApplication: 0 });

    const rows = await scanRows();
    const byPan = Object.fromEntries(rows.map((x) => [x.panId, x]));
    expect(byPan.p1).toMatchObject({ outcome: 'ALLOTTED', sharesAllotted: 150, attemptCount: 1, ipoSymbol: 'TESTIPO' });
    expect(byPan.p3).toMatchObject({ outcome: 'MANUAL_VERIFICATION_REQUIRED', lastErrorCode: 'HTTP_ERROR' });

    const apps = await getDb().select().from(schema.ipoApplicationsTable);
    expect(apps.map((a) => a.panId)).toEqual(['p1']);
    const notes = await getDb().select().from(schema.notificationsTable);
    expect(notes).toHaveLength(1);

    // Next cycle: final answers are not asked again; the unreadable one is retried.
    calls.length = 0;
    const again = await scanSavedPans(NOW, gateway, { jitter: false });
    expect(again.scanned).toBe(1);
    expect(calls).toEqual(['CCCCC3333C']);
    const p3 = (await scanRows()).find((x) => x.panId === 'p3');
    expect(p3?.attemptCount).toBe(2);
    expect(await getDb().select().from(schema.notificationsTable)).toHaveLength(1);
  });

  it('trusts "no record" as "didn\'t apply" only after the registrar has returned a real record for the IPO', async () => {
    await seedPan(userId, { id: 'p2', pan: 'BBBBB2222B', name: 'Spouse' });
    const calls: string[] = [];
    const noRecord: AdapterOutcome = { status: 'NOT_ALLOTTED', errorCode: 'NO_APPLICATION', sharesAllotted: 0, message: 'none' };
    const gateway = gatewayReturning({ BBBBB2222B: noRecord, AAAAA1111A: { status: 'ALLOTTED', sharesAllotted: 150, message: 'ok' } }, { calls });

    // Nothing proves the requests work yet: kept open and asked again (never cached).
    expect((await scanSavedPans(NOW, gateway, { jitter: false })).noApplication).toBe(1);
    expect((await scanRows())[0]).toMatchObject({ outcome: 'NO_RECORD', applicationId: null });
    await scanSavedPans(NOW, gateway, { jitter: false });
    expect(calls).toEqual(['BBBBB2222B', 'BBBBB2222B']);
    expect((await scanRows())[0].attemptCount).toBe(2);

    // Another PAN gets a real record for this IPO: the next "no record" is final.
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    await scanSavedPans(NOW, gateway, { jitter: false });
    await scanSavedPans(NOW, gateway, { jitter: false });
    const p2 = (await scanRows()).find((x) => x.panId === 'p2');
    expect(p2?.outcome).toBe('NO_APPLICATION');
    calls.length = 0;
    await scanSavedPans(NOW, gateway, { jitter: false });
    expect(calls).toEqual([]);
    expect(await getDb().select().from(schema.ipoApplicationsTable)).toHaveLength(1); // p1 only
  });

  it('waits for the link on allotment day, then scans once it is seen live', async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    const calls: string[] = [];
    const noon = new Date('2026-11-04T06:30:00Z'); // 12:00 IST on the allotment date
    const gw = gatewayReturning({ AAAAA1111A: { status: 'ALLOTTED', sharesAllotted: 150, message: 'ok' } }, { now: noon, calls });
    expect((await scanSavedPans(noon, gw, { jitter: false })).scanned).toBe(0);

    await getDb().update(schema.iposTable).set({ allotmentLinkLiveAt: noon });
    expect((await scanSavedPans(noon, gw, { jitter: false })).scanned).toBe(1);
    expect(calls).toEqual(['AAAAA1111A']);
  });

  it('scans from 18:00 IST on allotment day even when the link was not seen opening', async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    const evening = new Date('2026-11-04T12:31:00Z'); // 18:01 IST
    const gw = gatewayReturning({}, { now: evening });
    expect((await scanSavedPans(evening, gw, { jitter: false })).scanned).toBe(1);
  });

  it('does nothing while automatic look-ups are off', async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    const calls: string[] = [];
    const gw = gatewayReturning({}, { directQuery: false, calls });
    expect((await scanSavedPans(NOW, gw, { jitter: false })).scanned).toBe(0);
    expect(calls).toHaveLength(0);
    expect(await scanRows()).toHaveLength(0);
  });

  it('does not scan IPOs whose allotment was more than three days ago', async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    const later = new Date('2026-11-09T06:00:00Z');
    expect((await scanSavedPans(later, gatewayReturning({}, { now: later }), { jitter: false })).scanned).toBe(0);
  });

  it('leaves PANs with a recorded bid to the due-applications step', async () => {
    await seedApplication(userId, { id: 'a1', pan: 'AAAAA1111A' });
    const calls: string[] = [];
    expect((await scanSavedPans(NOW, gatewayReturning({}, { calls }), { jitter: false })).scanned).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('keeps to the per-cycle budget', async () => {
    for (let i = 0; i < 5; i++) await seedPan(userId, { id: `p${i}`, pan: `AAAAA111${i}A` });
    const r = await scanSavedPans(NOW, gatewayReturning({}), { budget: 2, jitter: false });
    expect(r.scanned).toBe(2);
    expect(await scanRows()).toHaveLength(2);
  });

  it("scans every user's saved PANs and keeps each user's results apart", async () => {
    const other = (await seedUser('usr_other', 'other@example.com')).id;
    await optIn(other);
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    await seedPan(other, { id: 'q1', pan: 'BBBBB2222B' });
    const gw = gatewayReturning({
      AAAAA1111A: { status: 'ALLOTTED', sharesAllotted: 150, message: 'ok' },
      BBBBB2222B: { status: 'NOT_ALLOTTED', sharesAllotted: 0, sharesApplied: 150, message: 'no' },
    });
    expect((await scanSavedPans(NOW, gw, { jitter: false })).finals).toBe(2);
    const apps = await getDb().select().from(schema.ipoApplicationsTable);
    expect(Object.fromEntries(apps.map((a) => [a.panId, a.userId]))).toEqual({ p1: userId, q1: other });
    const notes = await getDb().select().from(schema.notificationsTable);
    expect(notes.map((n) => n.userId).sort()).toEqual([userId, other].sort());
  });

  it('skips users who have not turned automatic checks on, and stops when one turns them off', async () => {
    const other = (await seedUser('usr_other', 'other@example.com')).id; // not opted in
    await seedPan(other, { id: 'q1', pan: 'BBBBB2222B' });
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    const calls: string[] = [];
    const gw = gatewayReturning({}, { calls });
    expect((await scanSavedPans(NOW, gw, { jitter: false })).scanned).toBe(1);
    expect(calls).toEqual(['AAAAA1111A']);

    await optIn(userId, false);
    calls.length = 0;
    expect((await scanSavedPans(NOW, gw, { jitter: false })).scanned).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('runs inside the allotment cycle', async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    const gateway = gatewayReturning({ AAAAA1111A: { status: 'ALLOTTED', sharesAllotted: 150, message: 'ok' } });
    const r = await runAllotmentCycle({ now: NOW, gateway, jitter: false });
    expect(r.scanned).toBe(1);
    expect(r.finals).toBe(1);
    expect(r.checked).toBe(0); // the recorded application is already final
  });

  it('watches the registrar list for IPOs when opted-in users only have saved PANs', async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    const t = new Date('2026-11-04T05:00:00Z'); // 10:30 IST on the allotment date
    const adapter: RegistrarAdapter = {
      slug: 'linkintime',
      async checkStatus() {
        return { status: 'MANUAL_VERIFICATION_REQUIRED', errorCode: 'HTTP_ERROR', message: 'n/a' };
      },
      async resolveCompanyId() {
        return 'CO9';
      },
    };
    const gw = new AllotmentGatewayService({ adapters: { linkintime: adapter }, redis: globalMemoryFallback as never, linkWatch: true, now: () => t });
    expect(await watchAllotmentLinks(t, gw)).toBe(1);
  });

  it('spaces out saved-PAN retries after 20 attempts', async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
    const gw = gatewayReturning({});
    await scanSavedPans(NOW, gw, { jitter: false });
    await getDb().update(schema.panAllotmentScansTable).set({ attemptCount: 20 });
    expect((await scanSavedPans(NOW, gw, { jitter: false })).scanned).toBe(0);
    const later = new Date(NOW.getTime() + 121 * 60_000);
    expect((await scanSavedPans(later, gw, { jitter: false })).scanned).toBe(1);
  });

  describe('checkAllSavedPans (the "Check all now" button)', () => {
    const answers: Record<string, AdapterOutcome> = {
      AAAAA1111A: { status: 'ALLOTTED', sharesAllotted: 150, sharesApplied: 150, message: 'ok' },
      BBBBB2222B: { status: 'NOT_ALLOTTED', sharesAllotted: 0, sharesApplied: 150, message: 'no' },
    };

    it('checks every saved PAN, with or without a recorded bid, even with automatic checks off', async () => {
      await optIn(userId, false);
      const other = (await seedUser('usr_other', 'other@example.com')).id;
      await seedPan(other, { id: 'q1', pan: 'DDDDD4444D' });
      await seedApplication(userId, { id: 'a1', pan: 'AAAAA1111A' }); // recorded bid
      await seedPan(userId, { id: 'p2', pan: 'BBBBB2222B' });
      await seedPan(userId, { id: 'p3', pan: 'CCCCC3333C' }); // registrar cannot be read
      const calls: string[] = [];
      const gw = gatewayReturning(answers, { calls });

      expect(await checkAllSavedPans(userId, 'testipo', { now: NOW, gateway: gw, jitter: false })).toEqual({ checked: 3, finals: 2, remaining: 0 });
      expect([...calls].sort()).toEqual(['AAAAA1111A', 'BBBBB2222B', 'CCCCC3333C']);
      const apps = await getDb().select().from(schema.ipoApplicationsTable);
      expect(Object.fromEntries(apps.map((a) => [a.panId, a.allotmentStatus]))).toEqual({ pan_a1: 'ALLOTTED', p2: 'NOT_ALLOTTED' });
      expect(await getDb().select().from(schema.notificationsTable)).toHaveLength(2);

      // Known results are not asked again.
      calls.length = 0;
      expect((await checkAllSavedPans(userId, 'TESTIPO', { now: NOW, gateway: gw, jitter: false })).checked).toBe(1);
      expect(calls).toEqual(['CCCCC3333C']);
    });

    it('works for an IPO the scheduled scan no longer covers', async () => {
      await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
      const later = new Date('2026-12-20T06:00:00Z');
      const gw = gatewayReturning(answers, { now: later });
      expect((await checkAllSavedPans(userId, 'TESTIPO', { now: later, gateway: gw, jitter: false })).finals).toBe(1);
    });

    it('checks at most 20 PANs a call, the least recently checked first', async () => {
      for (let i = 0; i < 22; i++) await seedPan(userId, { id: `p${i}`, pan: `AAAAA${1000 + i}B` });
      const calls: string[] = [];
      // Only a registrar that answers "no record" keeps every PAN open without tripping the circuit breaker.
      const noRecord: AdapterOutcome = { status: 'NOT_ALLOTTED', errorCode: 'NO_APPLICATION', sharesAllotted: 0, message: 'none' };
      const gw = gatewayReturning(Object.fromEntries(Array.from({ length: 22 }, (_, i) => [`AAAAA${1000 + i}B`, noRecord])), { calls });
      expect(await checkAllSavedPans(userId, 'TESTIPO', { now: NOW, gateway: gw, jitter: false })).toMatchObject({ checked: 20, remaining: 2 });
      const first = new Set(calls);
      calls.length = 0;
      await checkAllSavedPans(userId, 'TESTIPO', { now: new Date(NOW.getTime() + 60_000), gateway: gw, jitter: false });
      expect(calls.filter((c) => !first.has(c))).toHaveLength(2);
    });

    it('does not overwrite a result while another check of the same PAN is running', async () => {
      await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A' });
      const gw = gatewayReturning({});
      await checkAllSavedPans(userId, 'TESTIPO', { now: NOW, gateway: gw, jitter: false });
      await globalMemoryFallback.set(lockKey('TESTIPO', hashPan('AAAAA1111A')), '1', 'PX', 30_000, 'NX');
      await checkAllSavedPans(userId, 'TESTIPO', { now: NOW, gateway: gw, jitter: false });
      expect((await scanRows())[0]).toMatchObject({ outcome: 'MANUAL_VERIFICATION_REQUIRED', attemptCount: 1 });
    });
  });
});
