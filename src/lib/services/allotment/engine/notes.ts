import { and, asc, desc, eq, isNotNull } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { maskPan } from '@/lib/security/panEncryption';
import { effectiveRegistrarSlug } from '@/lib/registrars';
import { IpoRepository } from '@/lib/repositories/ipo.repository';
import { PnLCalculationService } from '@/lib/services/pnl.service';
import { listUserApplications } from './applications';
import { AllotmentGatewayService } from './gateway';

/**
 * Allotment-day follows ("notify me") and results the user notes down after checking the registrar.
 * A result tied to one of the user's recorded applications also finalises that application, so the
 * portfolio and P&L pick it up and the scheduler stops checking it.
 */

export type NotedOutcome = 'ALLOTTED' | 'NOT_ALLOTTED' | 'PENDING';
export const USER_RECORDED = 'USER_RECORDED';

export class AllotmentNoteError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404
  ) {
    super(message);
    this.name = 'AllotmentNoteError';
  }
}

/** Free text never keeps a full PAN: anything PAN-shaped is masked before it is stored. */
export function maskPansInText(text: string): string {
  return text.replace(/\b[A-Za-z]{5}[0-9]{4}[A-Za-z]\b/g, (m) => maskPan(m.toUpperCase()));
}

/* ------------------------------------------------------------------ follows */

export async function isFollowing(userId: string, symbol: string): Promise<boolean> {
  const t = schema.allotmentFollowsTable;
  const rows = await getDb()
    .select({ id: t.id })
    .from(t)
    .where(and(eq(t.userId, userId), eq(t.symbol, symbol.toUpperCase())))
    .limit(1);
  return rows.length > 0;
}

export async function followIpo(userId: string, symbol: string): Promise<void> {
  await getDb().insert(schema.allotmentFollowsTable).values({ userId, symbol: symbol.toUpperCase() }).onConflictDoNothing();
}

export async function unfollowIpo(userId: string, symbol: string): Promise<void> {
  const t = schema.allotmentFollowsTable;
  await getDb()
    .delete(t)
    .where(and(eq(t.userId, userId), eq(t.symbol, symbol.toUpperCase())));
}

/* ------------------------------------------------------------------ notes */

export interface NoteInput {
  symbol: string;
  id?: string;
  applicationId?: string;
  holderLabel?: string;
  outcome: NotedOutcome;
  sharesAllotted?: number;
  note?: string;
}

export async function listNotes(userId: string, symbol: string) {
  const t = schema.allotmentNotesTable;
  return getDb()
    .select()
    .from(t)
    .where(and(eq(t.userId, userId), eq(t.symbol, symbol.toUpperCase())))
    .orderBy(desc(t.updatedAt));
}

/** The user's recorded applications for one IPO, with what the results tab needs (PANs stay masked). */
export async function applicationsForResults(userId: string, symbol: string) {
  return (await listUserApplications(userId, symbol)).map((a) => ({
    id: a.id,
    holderName: a.holderName,
    relationship: a.relationship,
    panNumber: a.panNumber,
    lots: a.lots,
    shares: a.shares,
    blockedAmount: a.blockedAmount,
    allotmentStatus: a.allotmentStatus,
    allottedShares: a.allottedShares ?? 0,
    recordedByUser: a.lastErrorCode === USER_RECORDED,
    /** Recorded by the saved-PAN scan after the registrar showed an application for this PAN. */
    foundAutomatically: a.id.startsWith('auto_'),
  }));
}

/** Whether the user turned on automatic registrar look-ups of their saved PANs (off by default). */
export async function getAutoAllotmentCheck(userId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ on: schema.usersTable.autoAllotmentCheck })
    .from(schema.usersTable)
    .where(eq(schema.usersTable.id, userId))
    .limit(1);
  return Boolean(row?.on);
}

/** Turns automatic look-ups of the user's saved PANs on or off; false when the account is not in the database. */
export async function setAutoAllotmentCheck(userId: string, enabled: boolean): Promise<boolean> {
  const updated = await getDb()
    .update(schema.usersTable)
    .set({ autoAllotmentCheck: enabled, updatedAt: new Date() })
    .where(eq(schema.usersTable.id, userId))
    .returning({ id: schema.usersTable.id });
  return updated.length > 0;
}

const isFinal = (status: string) => status === 'ALLOTTED' || status === 'NOT_ALLOTTED';

/** Error codes of a check that never reached the registrar, or has nothing to report yet. */
const NOT_ASKED = new Set(['NOT_PUBLISHED', 'LOCKED', 'DIRECT_QUERY_DISABLED', 'UNSUPPORTED_REGISTRAR', USER_RECORDED]);

/** A recorded application's status in saved-PAN terms (null while the registrar has not been asked). */
function applicationOutcome(app: { allotmentStatus: string; lastErrorCode: string | null }): string | null {
  if (isFinal(app.allotmentStatus)) return app.allotmentStatus;
  if (!app.lastErrorCode || NOT_ASKED.has(app.lastErrorCode)) return null;
  return app.lastErrorCode === 'NO_APPLICATION' ? 'NO_RECORD' : 'MANUAL_VERIFICATION_REQUIRED';
}

/**
 * The user's saved PANs with the registrar look-up for one IPO: the outcome once looked up, or null while
 * not yet checked. A PAN with a recorded application shows that application's status. PANs are masked. `enabled` is the user's own on/off choice; `autoCheck`
 * is false where automatic look-ups are not available for this IPO's registrar, so the page can point to
 * the registrar link instead.
 */
export async function savedPansForResults(userId: string, symbol: string) {
  const pans = schema.familyPansTable;
  const scans = schema.panAllotmentScansTable;
  const sym = symbol.toUpperCase();
  const [rows, ipo, enabled, applications] = await Promise.all([
    getDb()
      .select({
        panId: pans.id,
        holderName: pans.name,
        relationship: pans.relationship,
        panNumber: pans.pan,
        outcome: scans.outcome,
        sharesAllotted: scans.sharesAllotted,
        checkedAt: scans.checkedAt,
        errorCode: scans.lastErrorCode,
      })
      .from(pans)
      .leftJoin(scans, and(eq(scans.panId, pans.id), eq(scans.ipoSymbol, sym)))
      .where(and(eq(pans.userId, userId), isNotNull(pans.panEncrypted)))
      .orderBy(asc(pans.createdAt), asc(pans.id)),
    IpoRepository.getBySymbol(sym),
    getAutoAllotmentCheck(userId),
    listUserApplications(userId, sym),
  ]);
  const autoCheck = ipo ? new AllotmentGatewayService().canQuery(effectiveRegistrarSlug(ipo.registrarSlug, ipo.registrar)) : false;
  return {
    enabled,
    autoCheck,
    pans: rows.map((r) => {
      const own = applications.filter((a) => a.panId === r.panId);
      const app = own.find((a) => isFinal(a.allotmentStatus)) ?? own[0];
      const found = app
        ? { outcome: applicationOutcome(app), sharesAllotted: app.allottedShares ?? 0, checkedAt: app.checkedAt, errorCode: app.lastErrorCode }
        : r;
      return {
        panId: r.panId,
        holderName: r.holderName,
        relationship: r.relationship,
        panNumber: maskPan(r.panNumber),
        outcome: found.outcome ?? null,
        sharesAllotted: found.sharesAllotted ?? 0,
        checkedAt: found.checkedAt ? found.checkedAt.toISOString() : null,
        errorCode: found.errorCode ?? null,
      };
    }),
  };
}

async function applyToApplication(userId: string, applicationId: string, outcome: NotedOutcome, shares: number) {
  const apps = schema.ipoApplicationsTable;
  await getDb()
    .update(apps)
    .set({
      allotmentStatus: outcome,
      allottedShares: outcome === 'ALLOTTED' ? shares : 0,
      status: outcome === 'ALLOTTED' ? 'Allotted' : outcome === 'NOT_ALLOTTED' ? 'Not Allotted' : 'Applied',
      checkedAt: new Date(),
      lastErrorCode: outcome === 'PENDING' ? null : USER_RECORDED,
    })
    .where(and(eq(apps.id, applicationId), eq(apps.userId, userId)));
  await PnLCalculationService.syncUserPnL(userId);
}

export async function saveNote(userId: string, input: NoteInput) {
  const db = getDb();
  const symbol = input.symbol.toUpperCase();
  const notes = schema.allotmentNotesTable;
  const note = input.note?.trim() ? maskPansInText(input.note.trim()).slice(0, 500) : null;
  let holderLabel = input.holderLabel?.trim() ? maskPansInText(input.holderLabel.trim()).slice(0, 128) : '';
  let shares = input.outcome === 'ALLOTTED' ? Math.max(0, Math.floor(input.sharesAllotted ?? 0)) : 0;

  if (input.outcome === 'ALLOTTED' && shares <= 0) throw new AllotmentNoteError('Enter how many shares were allotted.', 400);

  if (input.applicationId) {
    const app = (await listUserApplications(userId, symbol)).find((a) => a.id === input.applicationId);
    if (!app) throw new AllotmentNoteError('Application not found for this IPO.', 404);
    if (shares > app.shares) throw new AllotmentNoteError(`Allotted shares can't exceed the ${app.shares} applied for.`, 400);
    holderLabel = `${app.holderName} (${app.panNumber})`.slice(0, 128);
    await applyToApplication(userId, app.id, input.outcome, shares);

    const values = { userId, symbol, applicationId: app.id, holderLabel, outcome: input.outcome, sharesAllotted: shares, note, updatedAt: new Date() };
    const [row] = await db
      .insert(notes)
      .values({ id: `an_${crypto.randomUUID()}`, ...values })
      .onConflictDoUpdate({ target: [notes.userId, notes.applicationId], set: values })
      .returning();
    return row;
  }

  if (!holderLabel) throw new AllotmentNoteError('Add whose application this is (a name or label).', 400);
  shares = Math.min(shares, 1_000_000);
  const values = { userId, symbol, applicationId: null, holderLabel, outcome: input.outcome, sharesAllotted: shares, note, updatedAt: new Date() };

  if (input.id) {
    const [row] = await db
      .update(notes)
      .set(values)
      .where(and(eq(notes.id, input.id), eq(notes.userId, userId), eq(notes.symbol, symbol)))
      .returning();
    if (!row) throw new AllotmentNoteError('Note not found.', 404);
    return row;
  }
  const [row] = await db
    .insert(notes)
    .values({ id: `an_${crypto.randomUUID()}`, ...values })
    .returning();
  return row;
}

/** Deletes a note. A result the user recorded on an application is undone (back to pending). */
export async function deleteNote(userId: string, id: string): Promise<boolean> {
  const db = getDb();
  const notes = schema.allotmentNotesTable;
  const [row] = await db
    .delete(notes)
    .where(and(eq(notes.id, id), eq(notes.userId, userId)))
    .returning();
  if (!row) return false;
  if (row.applicationId) {
    const apps = schema.ipoApplicationsTable;
    const [app] = await db
      .select({ lastErrorCode: apps.lastErrorCode })
      .from(apps)
      .where(and(eq(apps.id, row.applicationId), eq(apps.userId, userId)))
      .limit(1);
    if (app?.lastErrorCode === USER_RECORDED) await applyToApplication(userId, row.applicationId, 'PENDING', 0);
  }
  return true;
}
