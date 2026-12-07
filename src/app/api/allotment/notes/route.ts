import { NextResponse } from 'next/server';
import { requestLogger } from '@/lib/logger.util';
import { z } from 'zod';
import { DatabaseUnavailableError } from '@/db';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { applyRateLimitHeaders, checkRateLimitDistributed } from '@/lib/security/rateLimiter';
import { publicErrorMessage } from '@/lib/security/apiError';
import {
  AllotmentNoteError,
  applicationsForResults,
  deleteNote,
  isFollowing,
  listNotes,
  saveNote,
  savedPansForResults,
} from '@/lib/services/allotment/engine/notes';

export const dynamic = 'force-dynamic';

const SymbolSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[A-Za-z0-9&._-]+$/)
  .transform((s) => s.toUpperCase());
const IdSchema = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/);

const NoteBody = z.object({
  symbol: SymbolSchema,
  id: IdSchema.optional(),
  applicationId: IdSchema.optional(),
  holderLabel: z.string().trim().max(128).optional(),
  outcome: z.enum(['ALLOTTED', 'NOT_ALLOTTED', 'PENDING']),
  sharesAllotted: z.coerce.number().int().min(0).max(1_000_000).optional(),
  note: z.string().max(500).optional(),
});

function fail(err: unknown, where: string, request: Request) {
  if (err instanceof AllotmentNoteError) return NextResponse.json({ success: false, error: err.message }, { status: err.status });
  if (err instanceof DatabaseUnavailableError) {
    return NextResponse.json({ success: false, error: 'Saved results are temporarily unavailable.' }, { status: 503 });
  }
  requestLogger(request, `/api/allotment/notes ${where}`).error('Request failed', { err });
  return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
}

async function limited(userId: string) {
  const limit = await checkRateLimitDistributed(`allotment-notes:${userId}`, 'mutating');
  if (limit.allowed) return null;
  const res = NextResponse.json({ success: false, error: `Too many requests. Try again in ${limit.resetSeconds}s.` }, { status: 429 });
  applyRateLimitHeaders(res.headers, limit);
  return res;
}

/** GET /api/allotment/notes?symbol=X -> the user's noted results, recorded applications, saved-PAN look-ups and alert status for X. */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const symbol = SymbolSchema.safeParse(new URL(request.url).searchParams.get('symbol') ?? '');
  if (!symbol.success) return NextResponse.json({ success: false, error: 'A valid IPO symbol is required.' }, { status: 400 });
  try {
    const [notes, applications, following, savedPans] = await Promise.all([
      listNotes(user.id, symbol.data),
      applicationsForResults(user.id, symbol.data),
      isFollowing(user.id, symbol.data),
      savedPansForResults(user.id, symbol.data),
    ]);
    return NextResponse.json({ success: true, data: { symbol: symbol.data, notes, applications, following, savedPans } });
  } catch (err) {
    return fail(err, 'GET', request);
  }
}

/**
 * POST /api/allotment/notes -> note down a result.
 *  { symbol, applicationId, outcome, sharesAllotted? } also finalises that recorded application (portfolio + P&L).
 *  { symbol, holderLabel, outcome, sharesAllotted?, note?, id? } saves or updates a free-form note.
 */
export async function POST(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const tooMany = await limited(user.id);
  if (tooMany) return tooMany;
  const body = NoteBody.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ success: false, error: body.error.issues[0]?.message || 'Invalid request.' }, { status: 400 });
  }
  try {
    return NextResponse.json({ success: true, data: await saveNote(user.id, body.data) });
  } catch (err) {
    return fail(err, 'POST', request);
  }
}

/** DELETE /api/allotment/notes?id=X -> remove a note (a result recorded on an application goes back to pending). */
export async function DELETE(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const tooMany = await limited(user.id);
  if (tooMany) return tooMany;
  const id = IdSchema.safeParse(new URL(request.url).searchParams.get('id') ?? '');
  if (!id.success) return NextResponse.json({ success: false, error: 'A note id is required.' }, { status: 400 });
  try {
    const removed = await deleteNote(user.id, id.data);
    if (!removed) return NextResponse.json({ success: false, error: 'Note not found.' }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (err) {
    return fail(err, 'DELETE', request);
  }
}
