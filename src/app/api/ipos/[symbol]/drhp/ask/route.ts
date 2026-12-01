import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isDatabaseConfigured } from '@/db';
import { requireAiAccess } from '@/lib/security/aiGuard';
import { apiErrorResponse } from '@/lib/security/apiError';
import { QuestionSchema, SymbolSchema, firstIssue } from '@/lib/security/schemas';
import { askDocument } from '@/lib/services/drhp/analyst.service';
import { getIpoDrhpStatus } from '@/lib/services/drhp/pipeline';
import { AiQuotaError } from '@/lib/services/drhp/config';

/** Grounded Q&A over an IPO's indexed RHP/DRHP: answers only from the document, with page numbers. */

export const dynamic = 'force-dynamic';

const Body = z.object({ question: QuestionSchema });

export async function POST(req: Request, props: { params: Promise<{ symbol: string }> }) {
  const access = await requireAiAccess(req);
  if ('response' in access) return access.response;
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ success: false, error: 'Database is not configured.' }, { status: 503 });
  }
  const sym = SymbolSchema.safeParse((await props.params).symbol);
  if (!sym.success) return NextResponse.json({ success: false, error: 'Invalid symbol.' }, { status: 400 });
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ success: false, error: firstIssue(body.error) }, { status: 400 });
  try {
    const status = await getIpoDrhpStatus(sym.data.toUpperCase());
    if (!status.documentId || status.state === 'NO_DOCUMENT' || status.state === 'NOT_STARTED') {
      return NextResponse.json({ success: false, error: 'This IPO’s offer document has not been indexed yet.' }, { status: 409 });
    }
    const answer = await askDocument(status.documentId, body.data.question);
    return NextResponse.json({ success: true, data: answer });
  } catch (err) {
    if (err instanceof AiQuotaError) {
      return NextResponse.json({ success: false, error: 'The AI quota is used up for now. Please try again later.' }, { status: 429 });
    }
    return apiErrorResponse(err, '/api/ipos/[symbol]/drhp/ask');
  }
}
