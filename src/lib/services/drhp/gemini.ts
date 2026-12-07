import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { env, requireGemini, AiQuotaError } from './config';

function isQuotaError(err: unknown): boolean {
  const e = err as { status?: number; code?: number; message?: string };
  return e?.status === 429 || e?.code === 429 || /RESOURCE_EXHAUSTED|"code":\s*429|exceeded your current quota/i.test(e?.message || '');
}

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (isQuotaError(err)) throw new AiQuotaError('Gemini');
    throw err;
  }
}

/**
 * Thin Gemini wrapper: embeddings and schema-constrained JSON generation. Errors surface to the
 * caller (no silent fallback to canned text).
 */

let client: GoogleGenAI | null = null;
function ai(): GoogleGenAI {
  if (!client) client = new GoogleGenAI({ apiKey: requireGemini().GEMINI_API_KEY });
  return client;
}

export const EMBEDDING_DIMENSIONS = 768;

export async function embedTexts(
  texts: string[],
  taskType: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY',
  timeoutMs = 60_000
): Promise<number[][]> {
  const out: number[][] = [];
  const BATCH = 50;
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH);
    const res = await guard(() => ai().models.embedContent({
      model: env().GEMINI_EMBED_MODEL,
      contents: batch,
      config: { taskType, outputDimensionality: EMBEDDING_DIMENSIONS, abortSignal: AbortSignal.timeout(timeoutMs) },
    }));
    const vectors = (res.embeddings || []).map((e) => normalize(e.values || []));
    if (vectors.length !== batch.length) throw new Error('Gemini returned an unexpected number of embeddings.');
    out.push(...vectors);
  }
  return out;
}

/** Truncated (MRL) Gemini embeddings must be re-normalised before cosine search. */
function normalize(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

function isOverloaded(err: unknown): boolean {
  const e = err as { status?: number; code?: number; message?: string };
  const name = (err as { name?: string })?.name;
  if (name === 'TimeoutError' || name === 'AbortError') return true;
  return e?.status === 503 || e?.status === 500 || e?.code === 503 || e?.code === 500 || /UNAVAILABLE|high demand|overloaded|aborted|timed out|"code":\s*50[03]/i.test(e?.message || '');
}

/** Models tried in order: the requested one, then current Flash aliases (separate quotas/capacity). */
export function modelChain(primary: string): string[] {
  const fallbacks = (process.env.GEMINI_FALLBACK_MODELS || 'gemini-flash-latest,gemini-3.5-flash,gemini-flash-lite-latest')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  return [...new Set([primary, ...fallbacks])];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Schema-constrained JSON generation. Transient errors (503 "high demand", 500) are retried with
 * back-off, then the next model in the chain is tried; a quota error on one model also moves on.
 * AiQuotaError is thrown only when every model is out of quota.
 */
export async function generateJson<T extends z.ZodTypeAny>(opts: {
  schema: T;
  system: string;
  prompt: string;
  model?: string;
  temperature?: number;
  /** Per-call timeout (default 90 s). Interactive features should pass a short one. */
  timeoutMs?: number;
  /** Attempts per model on transient errors (default 3). */
  attemptsPerModel?: number;
  /** How many models of the fallback chain to try (default all). */
  maxModels?: number;
  /** Told which model actually answered (after any fallback). */
  onModelUsed?: (model: string) => void;
}): Promise<z.infer<T>> {
  let lastErr: unknown;
  let allQuota = true;
  const attempts = Math.max(1, opts.attemptsPerModel ?? 3);
  const chain = modelChain(opts.model || env().GEMINI_ANALYSIS_MODEL).slice(0, Math.max(1, opts.maxModels ?? Infinity));
  for (const model of chain) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const res = await ai().models.generateContent({
          model,
          contents: opts.prompt,
          config: {
            systemInstruction: opts.system,
            temperature: opts.temperature ?? 0.1,
            responseMimeType: 'application/json',
            responseJsonSchema: z.toJSONSchema(opts.schema, { target: 'draft-7' }),
            // A stuck call must not hang the analysis: give up and retry / try the next model.
            abortSignal: AbortSignal.timeout(opts.timeoutMs ?? (Number(process.env.GEMINI_TIMEOUT_MS) || 45_000)),
          },
        });
        const text = res.text;
        if (!text) throw new Error('Gemini returned an empty response.');
        const parsed = opts.schema.parse(JSON.parse(text));
        opts.onModelUsed?.(model);
        return parsed;
      } catch (err) {
        lastErr = err;
        if (isQuotaError(err)) break; // next model
        allQuota = false;
        // "High demand" on one model: switch to the next model straight away rather than wait;
        // only the last model in the chain is retried with back-off.
        const isLastModel = model === chain[chain.length - 1];
        if (isOverloaded(err) && isLastModel && attempt < attempts - 1) {
          await sleep(2000 * 3 ** attempt);
          continue;
        }
        if (isOverloaded(err)) break; // next model
        throw err;
      }
    }
  }
  if (allQuota) throw new AiQuotaError('Gemini');
  throw lastErr;
}
