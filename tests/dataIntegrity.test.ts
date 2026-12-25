import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/testDb';
import { seedApplication, seedUser } from './helpers/seed';
import { DELETE as deleteApplication, GET as listApplications, POST as createApplication } from '@/app/api/applications/route';
import { DELETE as purgeData } from '@/app/api/user/data/route';
import { schema, type Database } from '@/db';

function req(path: string, method: string, cookie: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** What the user is told about their data must match what the database holds. */
describe('User data operations reach the database', () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeEach(async () => {
    ({ db, close } = await createTestDatabase());
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await close();
  });

  it('deletes an application record from the database', async () => {
    const { id, cookie } = await seedUser();
    await seedApplication(id, { id: 'app_del', pan: 'ABCDE1234F' });

    const res = await deleteApplication(req('/api/applications?id=app_del', 'DELETE', cookie));
    expect(res.status).toBe(200);
    expect(await db.select().from(schema.ipoApplicationsTable)).toHaveLength(0);
  });

  it("answers 404 and keeps the row when the application is another user's", async () => {
    const owner = await seedUser('usr_owner', 'owner@example.com');
    const other = await seedUser('usr_other', 'other@example.com');
    await seedApplication(owner.id, { id: 'app_owned', pan: 'ABCDE1234F' });

    const res = await deleteApplication(req('/api/applications?id=app_owned', 'DELETE', other.cookie));
    expect(res.status).toBe(404);
    expect(await db.select().from(schema.ipoApplicationsTable)).toHaveLength(1);
  });

  it('stores new applications in the database and lists them', async () => {
    const { id, cookie } = await seedUser();
    const { panId } = await seedApplication(id, { id: 'app_a', pan: 'ABCDE1234F', symbol: 'FIRST' });
    const res = await createApplication(
      req('/api/applications', 'POST', cookie, { ipoSymbol: 'SECOND', panId, lots: 1, bidPrice: 100, shares: 150 })
    );
    expect(res.status).toBe(200);
    expect(await db.select().from(schema.ipoApplicationsTable)).toHaveLength(2);
    const list = await (await listApplications(req('/api/applications', 'GET', cookie))).json();
    expect(list.data).toHaveLength(2);
  });

  it('does not report an application as recorded when the insert fails', async () => {
    const { id, cookie } = await seedUser();
    const { panId } = await seedApplication(id, { id: 'app_a', pan: 'ABCDE1234F', symbol: 'FIRST' });
    vi.spyOn(db, 'insert').mockImplementation(() => {
      throw new Error('insert failed');
    });
    const res = await createApplication(
      req('/api/applications', 'POST', cookie, { ipoSymbol: 'SECOND', panId, lots: 1, bidPrice: 100, shares: 150 })
    );
    expect(res.status).toBe(500);
  });

  it('erases every table that holds the user’s personal records, and nobody else’s', async () => {
    const me = await seedUser('usr_me', 'me@example.com');
    const other = await seedUser('usr_other', 'other@example.com');
    for (const u of [me, other]) {
      await seedApplication(u.id, { id: `app_${u.id}`, pan: u === me ? 'ABCDE1234F' : 'PQRSX5678K' });
      await db.insert(schema.allotmentNotesTable).values({ id: `note_${u.id}`, userId: u.id, symbol: 'X', holderLabel: 'Name', outcome: 'ALLOTTED' });
      await db.insert(schema.allotmentFollowsTable).values({ userId: u.id, symbol: 'X' });
      await db.insert(schema.pushSubscriptionsTable).values({ userId: u.id, endpoint: `https://push/${u.id}`, p256dh: 'k', auth: 'a' });
      await db.insert(schema.portfolioPnlJournalTable).values({
        userId: u.id, applicationId: `app_${u.id}`, symbol: 'X', sharesApplied: 1, sharesAllotted: 1,
        issuePrice: '1', investedAmount: '1', refundAmount: '0',
      });
      await db.insert(schema.notificationsTable).values({ id: `n_${u.id}`, userId: u.id, type: 'SYSTEM', title: 't', message: 'm' });
      await db.insert(schema.notificationLogTable).values({ applicationId: `app_${u.id}`, channel: 'IN_APP', outcome: 'ALLOTTED', status: 'SENT' });
    }

    await db.update(schema.usersTable).set({ primaryPan: 'ABCDE****F', primaryPanHash: 'h' });

    expect((await purgeData(req('/api/user/data', 'DELETE', me.cookie))).status).toBe(200);
    const users = await db.select().from(schema.usersTable);
    expect(users.find((u) => u.id === me.id)).toMatchObject({ primaryPan: null, primaryPanHash: null });
    expect(users.find((u) => u.id === other.id)).toMatchObject({ primaryPan: 'ABCDE****F' });

    const tables = [
      schema.familyPansTable, schema.ipoApplicationsTable, schema.allotmentNotesTable, schema.allotmentFollowsTable,
      schema.pushSubscriptionsTable, schema.portfolioPnlJournalTable, schema.notificationsTable,
    ];
    for (const t of tables) {
      const rows = await db.select().from(t);
      expect(rows.map((r) => r.userId)).toEqual([other.id]);
    }
    expect((await db.select().from(schema.notificationLogTable)).map((r) => r.applicationId)).toEqual([`app_${other.id}`]);
  });

  it('reports a failed erasure instead of claiming the data is gone', async () => {
    const { id, cookie } = await seedUser();
    await seedApplication(id, { id: 'app_a', pan: 'ABCDE1234F' });
    vi.spyOn(db, 'transaction').mockRejectedValue(new Error('db down'));
    vi.spyOn(db, 'delete').mockImplementation(() => {
      throw new Error('db down');
    });
    const res = await purgeData(req('/api/user/data', 'DELETE', cookie));
    expect(res.status).toBe(500);
    vi.restoreAllMocks();
    expect(await db.select().from(schema.familyPansTable).where(eq(schema.familyPansTable.userId, id))).toHaveLength(1);
  });
});
