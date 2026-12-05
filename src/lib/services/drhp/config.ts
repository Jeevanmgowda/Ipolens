/**
 * Configuration and error types for the DRHP analyst (src/lib/services/drhp).
 * Models default to the current Gemini Flash alias; override with environment variables.
 */

export interface DrhpConfig {
  GEMINI_API_KEY: string | undefined;
  GEMINI_ANALYSIS_MODEL: string;
  GEMINI_FAST_MODEL: string;
  GEMINI_EMBED_MODEL: string;
  DRHP_AUTO_DAILY_LIMIT: number;
  /** Analyses users may start from the DRHP Analyst per IST day (all IPOs together). */
  DRHP_ONDEMAND_DAILY_LIMIT: number;
  /** Which LLM provider answers: 'auto' = Groq when a key is set (Gemini as fallback). */
  DRHP_LLM_PROVIDER: 'auto' | 'groq' | 'gemini';
  GROQ_API_KEY: string | undefined;
  GROQ_BASE_URL: string;
  /** Strong model for the 4-checkpoint extraction. */
  GROQ_ANALYSIS_MODEL: string;
  /** Fast model for the summary, Q&A and the trading review. */
  GROQ_FAST_MODEL: string;
  /** Reasoning effort for the analysis tier ('low' | 'medium' | 'high'); the fast tier uses 'low'. */
  GROQ_REASONING_EFFORT: string;
  /**
   * Input budget per Groq request (estimated tokens). The free tier allows ~8K tokens per minute
   * per model, so requests are kept below that; raise it on a paid Groq plan.
   */
  GROQ_MAX_INPUT_TOKENS: number;
}

export function env(): DrhpConfig {
  const limit = Number(process.env.DRHP_AUTO_DAILY_LIMIT);
  return {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY || undefined,
    // Extraction reads given excerpts, so the low-latency Lite model is as accurate here and
    // 4-10x faster (measured on 500+ page RHPs); the chain falls back to Flash if it is busy.
    GEMINI_ANALYSIS_MODEL: process.env.GEMINI_ANALYSIS_MODEL || 'gemini-flash-lite-latest',
    GEMINI_FAST_MODEL: process.env.GEMINI_FAST_MODEL || 'gemini-flash-latest',
    GEMINI_EMBED_MODEL: process.env.GEMINI_EMBED_MODEL || 'gemini-embedding-001',
    DRHP_AUTO_DAILY_LIMIT: Number.isInteger(limit) && limit >= 0 ? Math.min(limit, 200) : 5,
    DRHP_ONDEMAND_DAILY_LIMIT: (() => {
      const n = Number(process.env.DRHP_ONDEMAND_DAILY_LIMIT);
      return Number.isInteger(n) && n >= 0 ? Math.min(n, 500) : 20;
    })(),
    DRHP_LLM_PROVIDER: (['groq', 'gemini'] as const).find((p) => p === process.env.DRHP_LLM_PROVIDER) ?? 'auto',
    GROQ_API_KEY: process.env.GROQ_API_KEY?.trim() || undefined,
    GROQ_BASE_URL: (process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/[/]+$/, ''),
    GROQ_ANALYSIS_MODEL: process.env.GROQ_ANALYSIS_MODEL || 'openai/gpt-oss-120b',
    GROQ_FAST_MODEL: process.env.GROQ_FAST_MODEL || 'openai/gpt-oss-20b',
    GROQ_REASONING_EFFORT: process.env.GROQ_REASONING_EFFORT || 'medium',
    GROQ_MAX_INPUT_TOKENS: (() => {
      const n = Number(process.env.GROQ_MAX_INPUT_TOKENS);
      return Number.isInteger(n) && n >= 1000 ? n : 5000;
    })(),
  };
}

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

export function requireGemini(): { GEMINI_API_KEY: string } {
  const key = env().GEMINI_API_KEY;
  if (!key) throw new ConfigurationError('Gemini AI is not configured (GEMINI_API_KEY).');
  return { GEMINI_API_KEY: key };
}

/** Gemini returned 429 / RESOURCE_EXHAUSTED: back off instead of retrying immediately. */
export class AiQuotaError extends Error {
  constructor(provider: string) {
    super(`${provider} quota is exhausted. Try again later.`);
    this.name = 'AiQuotaError';
  }
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

export class BadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadRequestError';
  }
}
