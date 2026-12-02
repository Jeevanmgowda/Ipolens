import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getDb, schema } from '@/db';
import { globalMemoryFallback } from '@/lib/redis';
import { AllotmentGatewayService } from '@/lib/services/allotment/engine/gateway';
import {
  announceAllotmentOut,
  announcementKey,
  linkLiveKey,
  runAllotmentCycle,
  selectDueApplications,
  watchAllotmentLinks,
} from '@/lib/services/allotment/engine/jobs';
import { notifyAllotmentOutcome, type ChannelSenders } from '@/lib/services/notification.service';
import { followIpo } from '@/lib/services/allotment/engine/notes';
import { getRegistrarHealth, recordRegistrarHealth } from '@/lib/services/allotment/engine/health';
import type { AdapterOutcome, RegistrarAdapter } from '@/lib/services/allotment/engine/types';
import { allotmentPhase, canStillAlert, isAllotmentPublished, isInAllotmentWindow, todayInIst } from '@/lib/allotmentWindow';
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
      async whatsapp() {},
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

  it('retries a failed WhatsApp send at most three times in all', async () => {
    let attempts = 0;
    const senders: ChannelSenders = {
      async webPush() {},
      async whatsapp() {
        attempts++;
        throw new Error('twilio down');
      },
    };
    await getDb().update(schema.usersTable).set({ phone: '9876543210', whatsappOptIn: true });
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
