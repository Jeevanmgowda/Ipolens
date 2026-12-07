import { NextResponse } from 'next/server';
import { afterResponse } from '@/lib/server/afterResponse';
import { z } from 'zod';
import { analyzeDrhpFiling, answerDrhpQuestion, DrhpDocumentRequiredError } from '@/services/geminiAnalyst';
import { apiErrorResponse } from '@/lib/security/apiError';
import { extractPdfText } from '@/lib/services/pdfText';
import { extractPdfPages } from '@/lib/services/drhp/document-parsing';
import { consumeAiQuota, requireAiUser } from '@/lib/security/aiGuard';
import { CompanyNameSchema, DrhpTextSchema, QuestionSchema, SymbolSchema, firstIssue } from '@/lib/security/schemas';
import { isDatabaseConfigured } from '@/db';
import { analyseIpo, analysesStartedToday, getIpoDrhpStatus, type IpoDrhpStatus } from '@/lib/services/drhp/pipeline';
import type { User } from '@/types/auth';
import { getSectionOutline, type SectionOutlineEntry } from '@/lib/services/drhp/document.service';
import { askDocument } from '@/lib/services/drhp/analyst.service';
import { AiQuotaError, env as drhpEnv } from '@/lib/services/drhp/config';
import { toUiAnalysis, toUiAnswer } from '@/lib/services/drhp/legacyView';

export const maxDuration = 300;

/**
 * Analysis of an IPO's real offer document (RHP/DRHP indexed in Supabase). Returns the stored
 * analysis, or starts one (within DRHP_AUTO_DAILY_LIMIT) and says it is being prepared. Never
 * falls back to a generated or template "DRHP".
 */
/** Chapter spans of the analysed document; an index lookup failure must not break the analysis. */
async function outlineFor(status: IpoDrhpStatus): Promise<SectionOutlineEntry[]> {
  const documentId = status.result?.documentId;
  if (!documentId) return [];
  return getSectionOutline(documentId).catch((err) => {
    console.warn('[drhp] section outline failed', status.symbol, (err as Error).message);
    return [];
  });
}

/**
 * Reading a stored analysis or the progress of a running one is free; only starting a new
 * analysis (or answering a question) spends the user's hourly AI quota.
 */
async function documentAnalysis(user: User, symbol: string, companyName?: string): Promise<Response> {
  const sym = symbol.toUpperCase();
  const status = await getIpoDrhpStatus(sym);
  if (status.result && status.state === 'READY') {
    return NextResponse.json({ success: true, data: toUiAnalysis(status, companyName, await outlineFor(status)), state: status.state });
  }
  if (status.state === 'NO_DOCUMENT') {
    return NextResponse.json(
      { success: false, state: status.state, error: `No RHP or DRHP has been published for ${sym} yet. Upload or paste the prospectus to analyse it.` },
      { status: 404 }
    );
  }
  let stage = status.stage;
  if (status.state !== 'PROCESSING') {
    // Started from the DRHP Analyst: its own daily allowance, separate from the background queue.
    const limit = drhpEnv().DRHP_ONDEMAND_DAILY_LIMIT;
    if ((await analysesStartedToday()) >= limit) {
      return NextResponse.json(
        { success: false, state: status.state, error: `Today's limit of ${limit} DRHP analyses is reached. ${sym} will be analysed automatically on a later run.` },
        { status: 429 }
      );
    }
    const limited = await consumeAiQuota(user);
    if (limited) return limited;
    afterResponse(async () => {
      await analyseIpo(sym).catch((err) => console.warn('[drhp] analysis failed', sym, (err as Error).message));
    });
    stage = status.documentId ? 'analysing' : 'downloading';
  }
  return NextResponse.json(
    {
      success: false,
      state: 'PROCESSING',
      stage,
      documentKind: status.documentKind,
      pageCount: status.pageCount,
      sourceUrl: status.sourceUrl,
      // An older analysis (e.g. of the DRHP while the RHP is being read) can be shown meanwhile.
      previous: status.result ? toUiAnalysis(status, companyName, await outlineFor(status)) : null,
      error: `Analysing ${sym} ${status.documentKind ?? 'offer document'}.`,
    },
    { status: 202 }
  );
}

async function documentAnswer(user: User, symbol: string, question: string): Promise<Response> {
  const status = await getIpoDrhpStatus(symbol.toUpperCase());
  if (!status.documentId || status.state === 'NO_DOCUMENT' || status.state === 'NOT_STARTED') {
    return NextResponse.json(
      { success: false, error: 'This IPO’s offer document has not been indexed yet. Run the analysis first, or upload the prospectus.' },
      { status: 409 }
    );
  }
  const limited = await consumeAiQuota(user);
  if (limited) return limited;
  try {
    const a = await askDocument(status.documentId, question);
    return NextResponse.json({ success: true, data: toUiAnswer(question, a) });
  } catch (err) {
    if (err instanceof AiQuotaError) {
      return NextResponse.json({ success: false, error: 'The AI quota is used up for now. Please try again later.' }, { status: 429 });
    }
    throw err;
  }
}

export const dynamic = 'force-dynamic';

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const AnalysisQuerySchema = z.object({
  symbol: SymbolSchema,
  companyName: CompanyNameSchema.optional(),
  question: QuestionSchema.optional(),
});

const AnalysisBodySchema = AnalysisQuerySchema.extend({
  drhpText: DrhpTextSchema.optional(),
});

/**
 * Read-only analysis of the shared DRHP index. DRHP text is no longer accepted on
 * GET: indexing is a state change and only happens via authenticated POST (H1).
 */
export async function GET(request: Request) {
  try {
    const access = await requireAiUser(request);
    if ('response' in access) return access.response;

    const { searchParams } = new URL(request.url);
    const parsed = AnalysisQuerySchema.safeParse({
      symbol: searchParams.get('symbol') ?? undefined,
      companyName: searchParams.get('companyName') ?? undefined,
      question: searchParams.get('question') ?? undefined,
    });
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: firstIssue(parsed.error) }, { status: 400 });
    }
    const { symbol, companyName, question } = parsed.data;

    if (isDatabaseConfigured()) {
      return question ? documentAnswer(access.user, symbol, question) : documentAnalysis(access.user, symbol, companyName);
    }

    const limited = await consumeAiQuota(access.user);
    if (limited) return limited;

    if (question) {
      const qaResult = await answerDrhpQuestion(symbol, question, undefined, access.user.id);
      return NextResponse.json({ success: true, data: qaResult });
    }

    const analysis = await analyzeDrhpFiling(symbol, companyName, undefined, access.user.id);
    return NextResponse.json({ success: true, data: analysis });
  } catch (err) {
    if (err instanceof DrhpDocumentRequiredError) {
      return NextResponse.json({ success: false, state: 'NO_DOCUMENT', error: (err as Error).message }, { status: 404 });
    }
    return apiErrorResponse(err, '/api/analysis');
  }
}

export async function POST(request: Request) {
  try {
    const access = await requireAiUser(request);
    if ('response' in access) return access.response;
    const userId = access.user.id;

    const contentType = request.headers.get('content-type') || '';

    // 1. Multipart file upload
    if (contentType.includes('multipart/form-data')) {
      const declaredLength = Number(request.headers.get('content-length') || 0);
      if (declaredLength > MAX_UPLOAD_BYTES + 1024 * 1024) {
        return NextResponse.json({ success: false, error: 'File size exceeds 25 MB limit for prospectus documents.' }, { status: 413 });
      }

      const formData = await request.formData();
      const file = formData.get('file');
      if (!(file instanceof File)) {
        return NextResponse.json({ success: false, error: 'No prospectus document uploaded' }, { status: 400 });
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        return NextResponse.json({ success: false, error: 'File size exceeds 25 MB limit for prospectus documents.' }, { status: 413 });
      }

      // With no company chosen for the upload, the issuer is read from the document itself.
      const identifyIssuer = !formData.get('symbol') && !formData.get('companyName');
      const fields = AnalysisQuerySchema.safeParse({
        symbol: (formData.get('symbol') as string) || file.name.split('.')[0].replace(/[^A-Za-z0-9]/g, '').slice(0, 10) || 'DRHPFILE',
        companyName: (formData.get('companyName') as string) || undefined,
        question: (formData.get('question') as string) || undefined,
      });
      if (!fields.success) {
        return NextResponse.json({ success: false, error: firstIssue(fields.error) }, { status: 400 });
      }
      const { symbol, question } = fields.data;
      const companyName = fields.data.companyName || symbol;

      // Accept PDFs by content (magic bytes), plain text otherwise; never trust the filename alone.
      const buffer = Buffer.from(await file.arrayBuffer());
      const isPdf = buffer.subarray(0, 5).toString('latin1') === '%PDF-';
      const looksBinary = !isPdf && buffer.subarray(0, 4096).includes(0);
      if (looksBinary) {
        return NextResponse.json({ success: false, error: 'Unsupported file type. Upload a PDF or a text file.' }, { status: 415 });
      }

      // PDF pages are kept apart (form feed) so the analysis can cite real page numbers.
      const pdfPages = isPdf ? await extractPdfPages(new Uint8Array(buffer)).catch(() => null) : null;
      let documentText = isPdf ? pdfPages?.join('\f').trim() || extractPdfText(buffer) : buffer.toString('utf-8');
      if (documentText.trim().length < 50) {
        return NextResponse.json(
          { success: false, error: 'No readable text was found in this file. If it is a scanned PDF, paste the prospectus text instead.' },
          { status: 422 }
        );
      }
      documentText = documentText.slice(0, 2_000_000);

      const uploadLimited = await consumeAiQuota(access.user);
      if (uploadLimited) return uploadLimited;

      // The browser sends the real page count when it extracted a large PDF's text itself.
      const sentPages = Number(formData.get('pageCount'));
      const knownPageCount =
        Number.isInteger(sentPages) && sentPages > 0 && sentPages <= 5000
          ? sentPages
          : pdfPages?.length || (documentText.includes('\f') ? documentText.split('\f').length : null);
      const estimatedPageCount = knownPageCount ?? Math.max(1, Math.ceil(documentText.length / 1500));

      if (question) {
        const qaResult = await answerDrhpQuestion(symbol, question, documentText, userId);
        return NextResponse.json({ success: true, data: qaResult });
      }

      const analysis = await analyzeDrhpFiling(symbol, companyName, documentText, userId, { identifyIssuer, pageCount: knownPageCount });
      analysis.documentName = file.name.slice(0, 200);
      analysis.pageCount = estimatedPageCount;
      analysis.extractionQuality = documentText.length > 500 ? 'HIGH' : 'MEDIUM';

      return NextResponse.json({
        success: true,
        data: analysis,
        documentMeta: {
          name: file.name.slice(0, 200),
          sizeKb: Math.round(file.size / 1024),
          pages: estimatedPageCount,
        },
      });
    }

    // 2. JSON payload
    const parsed = AnalysisBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: firstIssue(parsed.error) }, { status: 400 });
    }
    const { symbol, companyName, drhpText, question } = parsed.data;

    // No document supplied: use the IPO's real RHP/DRHP from Supabase.
    if (!drhpText && isDatabaseConfigured()) {
      return question ? documentAnswer(access.user, symbol, question) : documentAnalysis(access.user, symbol, companyName);
    }

    const limited = await consumeAiQuota(access.user);
    if (limited) return limited;

    if (question) {
      const qaResult = await answerDrhpQuestion(symbol, question, drhpText, userId);
      return NextResponse.json({ success: true, data: qaResult });
    }

    const analysis = await analyzeDrhpFiling(symbol, companyName, drhpText, userId);
    return NextResponse.json({ success: true, data: analysis });
  } catch (err) {
    if (err instanceof DrhpDocumentRequiredError) {
      return NextResponse.json({ success: false, state: 'NO_DOCUMENT', error: (err as Error).message }, { status: 404 });
    }
    return apiErrorResponse(err, '/api/analysis');
  }
}
