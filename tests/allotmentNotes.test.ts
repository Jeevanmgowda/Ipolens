import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import {
  AllotmentNoteError,
  applicationsForResults,
  deleteNote,
  followIpo,
  isFollowing,
  listNotes,
  maskPansInText,
  saveNote,
  savedPansForResults,
  unfollowIpo,
} from '@/lib/services/allotment/engine/notes';
import { createTestDatabase } from './helpers/testDb';
import { seedUser, seedIpo, seedApplication, seedPan } from './helpers/seed';

describe('allotment follows and noted results', () => {
  let close: () => Promise<void>;
  let userId: string;
  beforeEach(async () => {
    ({ close } = await createTestDatabase());
    userId = (await seedUser()).id;
    await seedIpo();
  });
  afterEach(async () => close());

  it('follows and unfollows an IPO idempotently', async () => {
    await followIpo(userId, 'testipo');
    await followIpo(userId, 'TESTIPO');
    expect(await isFollowing(userId, 'TESTIPO')).toBe(true);
    expect(await getDb().select().from(schema.allotmentFollowsTable)).toHaveLength(1);
    await unfollowIpo(userId, 'TESTIPO');
    expect(await isFollowing(userId, 'TESTIPO')).toBe(false);
  });

  it('noting a result on an application finalises it and updates the portfolio; undo reverts it', async () => {
    await seedApplication(userId, { id: 'a1', pan: 'AAAAA1111A', name: 'Asha' });
    const note = await saveNote(userId, { symbol: 'TESTIPO', applicationId: 'a1', outcome: 'ALLOTTED', sharesAllotted: 150 });
    expect(note.holderLabel).toBe('Asha (AAAAA****A)');

    const [app] = await getDb().select().from(schema.ipoApplicationsTable).where(eq(schema.ipoApplicationsTable.id, 'a1'));
    expect(app).toMatchObject({ allotmentStatus: 'ALLOTTED', allottedShares: 150, status: 'Allotted', lastErrorCode: 'USER_RECORDED' });
    expect(await getDb().select().from(schema.portfolioHoldingsTable)).toHaveLength(1);
    expect((await applicationsForResults(userId, 'TESTIPO'))[0].recordedByUser).toBe(true);

    // Correcting it keeps one note and removes the holding.
    await saveNote(userId, { symbol: 'TESTIPO', applicationId: 'a1', outcome: 'NOT_ALLOTTED' });
    expect(await listNotes(userId, 'TESTIPO')).toHaveLength(1);
    expect(await getDb().select().from(schema.portfolioHoldingsTable)).toHaveLength(0);
    expect(await getDb().select().from(schema.portfolioPnlJournalTable)).toHaveLength(1);

    expect(await deleteNote(userId, note.id)).toBe(true);
    const [reverted] = await getDb().select().from(schema.ipoApplicationsTable).where(eq(schema.ipoApplicationsTable.id, 'a1'));
    expect(reverted).toMatchObject({ allotmentStatus: 'PENDING', allottedShares: 0, status: 'Applied', lastErrorCode: null });
    expect(await getDb().select().from(schema.portfolioPnlJournalTable)).toHaveLength(0);
  });

  it('rejects impossible or foreign results', async () => {
    await seedApplication(userId, { id: 'a1', pan: 'AAAAA1111A' });
    await expect(saveNote(userId, { symbol: 'TESTIPO', applicationId: 'a1', outcome: 'ALLOTTED', sharesAllotted: 151 })).rejects.toBeInstanceOf(
      AllotmentNoteError
    );
    await expect(saveNote(userId, { symbol: 'TESTIPO', applicationId: 'a1', outcome: 'ALLOTTED' })).rejects.toThrow('how many shares');
    await expect(saveNote('someone_else', { symbol: 'TESTIPO', applicationId: 'a1', outcome: 'NOT_ALLOTTED' })).rejects.toThrow(
      'Application not found'
    );
    await expect(saveNote(userId, { symbol: 'TESTIPO', outcome: 'NOT_ALLOTTED' })).rejects.toThrow('whose application');
    expect(await deleteNote('someone_else', 'nope')).toBe(false);
  });

  it('stores free-form notes with full PANs masked', async () => {
    const n = await saveNote(userId, {
      symbol: 'testipo',
      holderLabel: 'Dad abcde1234f',
      outcome: 'ALLOTTED',
      sharesAllotted: 150,
      note: 'Applied via ZERDH9999Z bank',
    });
    expect(n.holderLabel).toBe('Dad ABCDE****F');
    expect(n.note).toBe('Applied via ZERDH****Z bank');
    expect(n.symbol).toBe('TESTIPO');
    const updated = await saveNote(userId, { symbol: 'TESTIPO', id: n.id, holderLabel: 'Dad', outcome: 'NOT_ALLOTTED' });
    expect(updated.sharesAllotted).toBe(0);
    expect(await listNotes(userId, 'TESTIPO')).toHaveLength(1);
    expect(maskPansInText('no pan here')).toBe('no pan here');
  });

  it("lists the user's saved PANs with their automatic look-up, masked and scoped to the user", async () => {
    await seedPan(userId, { id: 'p1', pan: 'AAAAA1111A', name: 'Asha' });
    await seedPan(userId, { id: 'p2', pan: 'BBBBB2222B', name: 'Ravi' });
    const other = (await seedUser('usr_other', 'other@example.com')).id;
    await seedPan(other, { id: 'q1', pan: 'CCCCC3333C' });
    await getDb().insert(schema.panAllotmentScansTable).values({
      id: 's1',
      userId,
      panId: 'p1',
      ipoSymbol: 'TESTIPO',
      outcome: 'ALLOTTED',
      sharesAllotted: 150,
    });

    const r = await savedPansForResults(userId, 'testipo');
    expect(r.pans.map((p) => p.panId)).toEqual(['p1', 'p2']);
    expect(r.pans[0]).toMatchObject({ holderName: 'Asha', panNumber: 'AAAAA****A', outcome: 'ALLOTTED', sharesAllotted: 150 });
    expect(r.pans[1]).toMatchObject({ outcome: null, sharesAllotted: 0, checkedAt: null });
    expect(JSON.stringify(r)).not.toMatch(/[A-Z]{5}[0-9]{4}[A-Z]/);
    expect(typeof r.autoCheck).toBe('boolean');
  });
});
