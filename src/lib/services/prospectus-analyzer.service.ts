import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { env as drhpEnv } from '@/lib/services/drhp/config';
import { MAX_PROMPT_DOCUMENT_CHARS, UNTRUSTED_DATA_RULE, wrapUntrusted } from '@/lib/security/promptSafety';

const IpoInsightSchema = z.object({
  verdict: z.enum(['SUBSCRIBE', 'AVOID', 'NEUTRAL']),
  confidenceScore: z.number().min(0).max(100),
  topStrengths: z.array(z.string().max(400)).max(10),
  topRisks: z.array(z.string().max(400)).max(10),
  anchorQuality: z.string().max(400).optional(),
});

export interface IpoInsightResponse {
  verdict: 'SUBSCRIBE' | 'AVOID' | 'NEUTRAL';
  confidenceScore: number;
  topStrengths: string[];
  topRisks: string[];
  anchorQuality: string;
}

const withTimeout = <T>(promise: Promise<T>, ms: number = 7000): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`API request timed out after ${ms}ms`)), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
};

/** Raised when the AI model is not configured or did not return a valid analysis. */
export class AiAnalysisUnavailableError extends Error {
  constructor() {
    super('AI analysis is unavailable right now. Please try again later.');
    this.name = 'AiAnalysisUnavailableError';
  }
}

export async function generateIpoInsight(
  companyName: string,
  drhpSummary: string
): Promise<IpoInsightResponse> {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;

  if (apiKey) {
    try {
      const ai = new GoogleGenAI({ apiKey });

      const prompt = `Analyze the following DRHP prospectus excerpt for ${companyName.slice(0, 150)}.
${UNTRUSTED_DATA_RULE}
Generate a structured analysis strictly conforming to the required schema.

Prospectus Context:
${wrapUntrusted('untrusted_document', drhpSummary, MAX_PROMPT_DOCUMENT_CHARS)}`;

      const response = await withTimeout(
        ai.models.generateContent({
          model: drhpEnv().GEMINI_FAST_MODEL,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'OBJECT',
              properties: {
                verdict: { type: 'STRING', enum: ['SUBSCRIBE', 'AVOID', 'NEUTRAL'] },
                confidenceScore: { type: 'NUMBER', description: 'Score between 0 and 100' },
                topStrengths: { type: 'ARRAY', items: { type: 'STRING' } },
                topRisks: { type: 'ARRAY', items: { type: 'STRING' } },
                anchorQuality: { type: 'STRING' },
              },
              required: ['verdict', 'confidenceScore', 'topStrengths', 'topRisks'],
            },
          },
        }),
        20_000
      );

      // Model output is untrusted: only accept it if it matches the schema.
      const validated = IpoInsightSchema.safeParse(JSON.parse(response.text || '{}'));
      if (validated.success) {
        return { anchorQuality: 'Not assessed', ...validated.data } as IpoInsightResponse;
      }
    } catch (aiErr) {
      console.warn('[ProspectusAnalyzer] Gemini Flash DRHP analysis notice, no analysis returned:', (aiErr as Error)?.message || 'offline');
    }
  }

  // No canned verdict: an analysis that was not produced from the document must not be shown.
  throw new AiAnalysisUnavailableError();
}
