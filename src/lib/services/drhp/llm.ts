import { z } from 'zod';
import { AiQuotaError, env } from './config';
import * as gemini from './gemini';
import { OpenAiError, generateJsonOpenAI, openAiAvailable } from './openai';

/**
 * Provider-neutral, schema-constrained JSON generation for the DRHP analyst and the trading review.
 *
 * Order (DRHP_LLM_PROVIDER):
 *  - auto (default): OpenAI when OPENAI_API_KEY is set, then the Gemini chain as fallback;
 *                    Gemini only when there is no OpenAI key (today's behaviour).
 *  - openai: OpenAI only.   - gemini: Gemini only.
 * `tier` picks the OpenAI model: 'analysis' (strong) for the checklist extraction, 'fast' for
 * summaries, Q&A and the trading review. `onModelUsed` reports the model that actually answered.
 */

export interface GenerateOptions<T extends z.ZodTypeAny> {
  schema: T;
  system: string;
  prompt: string;
  /** OpenAI model tier (default 'analysis'). */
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

function openAiModels(tier: 'analysis' | 'fast'): string[] {
  const cfg = env();
  // The analysis tier falls back to the efficient model before leaving OpenAI.
  return tier === 'analysis' ? [...new Set([cfg.OPENAI_ANALYSIS_MODEL, cfg.OPENAI_FAST_MODEL])] : [cfg.OPENAI_FAST_MODEL];
}

async function tryOpenAi<T extends z.ZodTypeAny>(opts: GenerateOptions<T>): Promise<{ value: z.infer<T> } | { quota: boolean; error: unknown }> {
  const tier = opts.tier ?? 'analysis';
  const attempts = Math.max(1, opts.attemptsPerModel ?? 2);
  let quota = true;
  let error: unknown = null;
  for (const model of openAiModels(tier)) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const value = await generateJsonOpenAI({ ...opts, model, tier, timeoutMs: opts.timeoutMs });
        opts.onModelUsed?.(`openai:${model}`);
        return { value };
      } catch (err) {
        error = err;
        if (err instanceof AiQuotaError) break; // billing: next model / provider
        quota = false;
        if (err instanceof OpenAiError && err.retryable && attempt < attempts - 1) {
          await sleep(err.retryAfterMs ?? 1500 * 2 ** attempt);
          continue;
        }
        if (err instanceof OpenAiError && err.status === 401) return { quota: false, error: err }; // bad key: skip OpenAI
        break; // invalid output, refusal, persistent errors: next model
      }
    }
  }
  return { quota, error };
}

export async function generateJson<T extends z.ZodTypeAny>(opts: GenerateOptions<T>): Promise<z.infer<T>> {
  const provider = env().DRHP_LLM_PROVIDER;
  const useOpenAi = provider !== 'gemini' && openAiAvailable();
  const useGemini = provider !== 'openai' || !useOpenAi;

  let openAiQuota = false;
  let openAiError: unknown = null;
  if (useOpenAi) {
    const r = await tryOpenAi(opts);
    if ('value' in r) return r.value;
    openAiQuota = r.quota;
    openAiError = r.error;
    if (!useGemini) {
      if (openAiQuota) throw new AiQuotaError('OpenAI');
      throw openAiError;
    }
    console.warn(`[llm] OpenAI unavailable (${(openAiError as Error)?.message || 'unknown'}); using Gemini.`);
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
    // Both providers out of quota: report quota so callers back off.
    if (err instanceof AiQuotaError && (!useOpenAi || openAiQuota)) throw new AiQuotaError(useOpenAi ? 'OpenAI and Gemini' : 'Gemini');
    throw err;
  }
}
