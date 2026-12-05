import { NextRequest, NextResponse } from 'next/server';
import { AiAnalysisUnavailableError, generateIpoInsight } from '@/lib/services/prospectus-analyzer.service';
import { apiErrorResponse } from '@/lib/security/apiError';
import { requireAiAccess } from '@/lib/security/aiGuard';
import { CompanyNameSchema, firstIssue } from '@/lib/security/schemas';
import { z } from 'zod';

const AnalyzeDrhpBodySchema = z.object({
  companyName: CompanyNameSchema.min(1, 'companyName is required'),
  drhpSummary: z.string().max(30_000).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const access = await requireAiAccess(req);
    if ('response' in access) return access.response;

    const parsed = AnalyzeDrhpBodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: firstIssue(parsed.error) }, { status: 400 });
    }
    const { companyName, drhpSummary } = parsed.data;

    if (!drhpSummary || drhpSummary.trim().length < 50) {
      return NextResponse.json(
        { success: false, error: 'drhpSummary (prospectus text, at least 50 characters) is required.' },
        { status: 400 }
      );
    }
    const context = drhpSummary;
    const insight = await generateIpoInsight(companyName, context);

    return NextResponse.json({
      success: true,
      companyName,
      insight,
    });
  } catch (err) {
    if (err instanceof AiAnalysisUnavailableError) {
      return NextResponse.json({ success: false, error: (err as Error).message }, { status: 503 });
    }
    return apiErrorResponse(err, '/api/market/analyze-drhp');
  }
}
