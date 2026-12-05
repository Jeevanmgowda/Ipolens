import { z } from 'zod';
import { AiQuotaError, env } from './config';
import * as gemini from './gemini';
import { GroqError, generateJsonGroq, groqAvailable } from './groq';

/**
 * Provider-neutral, schema-constrained JSON generation for the DRHP analyst and the trading review.
 *
 * Order (DRHP_LLM_PROVIDER):
 *  - auto (default): routed by job size when both keys are set.
 *      'analysis' (large, evidence-heavy extraction) -> Gemini first: big context, no per-minute
 *        token cap, so it reads more excerpts and finishes in seconds. Groq is the fallback.
 *      'fast' (summary, Q&A, trading review) -> Groq first: ~1s replies, and its small free-tier
 *        token budget is no longer used up by extraction. Gemini is the fallback.
 *    With only one key, that provider is used for everything.
 *  - groq: Groq only.   - gemini: Gemini only.
 * `tier` picks the Groq model: 'analysis' (strong) for the checklist extraction, 'fast' for
 * summaries, Q&A and the trading review. `onModelUsed` reports the model that actually answered.
 */

export interface GenerateOptions<T extends z.ZodTypeAny> {
  schema: T;
  system: string;
  prompt: string;
  /** Groq model tier (default 'analysis'). */
  tier?: 'analysis' | 'fast';
  /** Gemini model to start from (the Gemini fallback chain follows). */
  model?: string;
  temperature?: number;
  timeoutMs?: number;
  attemptsPerModel?: number;
  /** For the Gemini part: how many models of its chain to try. */
  maxModels?: number;
  onModelUsed?: (model: string) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function groqIsPrimary(tier: 'analysis' | 'fast' = 'analysis'): boolean {
  const cfg = env();
  if (cfg.DRHP_LLM_PROVIDER === 'gemini' || !groqAvailable()) return false;
  if (cfg.DRHP_LLM_PROVIDER === 'groq') return true;
  // auto: extraction goes to Gemini when it is configured (see the header comment).
  return !(tier === 'analysis' && cfg.GEMINI_API_KEY);
}

/**
 * Excerpts per extraction call. Groq's free tier allows ~8K tokens per minute, so fewer, focused
 * excerpts are sent while Groq answers extraction (450-word chunks ≈ 600 tokens each).
 */
export function maxExcerptsPerCall(defaultCount = 14): number {
  if (!groqIsPrimary('analysis')) return defaultCount;
  return Math.max(3, Math.min(defaultCount, Math.floor((env().GROQ_MAX_INPUT_TOKENS - 800) / 650)));
}

function groqModels(tier: 'analysis' | 'fast'): string[] {
  const cfg = env();
  // The analysis tier falls back to the fast model before leaving Groq.
  return tier === 'analysis' ? [...new Set([cfg.GROQ_ANALYSIS_MODEL, cfg.GROQ_FAST_MODEL])] : [cfg.GROQ_FAST_MODEL];
}

async function tryGroq<T extends z.ZodTypeAny>(opts: GenerateOptions<T>): Promise<{ value: z.infer<T> } | { quota: boolean; error: unknown }> {
  const tier = opts.tier ?? 'analysis';
  const attempts = Math.max(2, opts.attemptsPerModel ?? 3);
  let quota = true;
  let error: unknown = null;
  for (const model of groqModels(tier)) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const value = await generateJsonGroq({ ...opts, model, tier, timeoutMs: opts.timeoutMs });
        opts.onModelUsed?.(`groq:${model}`);
        return { value };
      } catch (err) {
        error = err;
        if (err instanceof AiQuotaError) break; // daily cap: next model / provider
        quota = false;
        if (err instanceof GroqError && err.status === 401) return { quota: false, error: err }; // bad key
        if (err instanceof GroqError && err.retryable && attempt < attempts - 1) {
          // Interactive callers (short timeouts) do not wait out a per-minute window.
          const wait = err.retryAfterMs ?? 1500 * 2 ** attempt;
          if (opts.timeoutMs && wait > opts.timeoutMs) break;
          await sleep(wait);
          continue;
        }
        break; // invalid output, too large, persistent errors: next model
      }
    }
  }
  return { quota, error };
}

export async function generateJson<T extends z.ZodTypeAny>(opts: GenerateOptions<T>): Promise<z.infer<T>> {
  const provider = env().DRHP_LLM_PROVIDER;
  const tier = opts.tier ?? 'analysis';
  const groqFirst = groqIsPrimary(tier);
  const geminiAllowed = provider !== 'groq' || !groqFirst;
  // Gemini-first jobs still fall back to Groq when every Gemini model is busy or out of quota.
  const groqFallback = !groqFirst && provider === 'auto' && groqAvailable();

  let groqQuota = false;
  if (groqFirst) {
    const r = await tryGroq(opts);
    if ('value' in r) return r.value;
    groqQuota = r.quota;
    if (!geminiAllowed) {
      if (groqQuota) throw new AiQuotaError('Groq');
      throw r.error;
    }
    console.warn(`[llm] Groq unavailable (${(r.error as Error)?.message || 'unknown'}); using Gemini.`);
  }

  try {
    return await gemini.generateJson({
      schema: opts.schema,
      system: opts.system,
      prompt: opts.prompt,
      model: opts.model ?? (opts.tier === 'fast' ? env().GEMINI_FAST_MODEL : undefined),
      temperature: opts.temperature,
      timeoutMs: opts.timeoutMs,
      attemptsPerModel: opts.attemptsPerModel,
      maxModels: opts.maxModels,
      onModelUsed: opts.onModelUsed,
    });
  } catch (err) {
    if (groqFallback) {
      console.warn(`[llm] Gemini unavailable (${(err as Error)?.message?.slice(0, 120) || 'unknown'}); using Groq.`);
      const r = await tryGroq(opts);
      if ('value' in r) return r.value;
      if (err instanceof AiQuotaError && r.quota) throw new AiQuotaError('Gemini and Groq');
      throw r.error ?? err;
    }
    if (err instanceof AiQuotaError && (!groqFirst || groqQuota)) throw new AiQuotaError(groqFirst ? 'Groq and Gemini' : 'Gemini');
    throw err;
  }
}
