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
}

export function env(): DrhpConfig {
  const limit = Number(process.env.DRHP_AUTO_DAILY_LIMIT);
  return {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY || undefined,
    GEMINI_ANALYSIS_MODEL: process.env.GEMINI_ANALYSIS_MODEL || 'gemini-flash-latest',
    GEMINI_FAST_MODEL: process.env.GEMINI_FAST_MODEL || 'gemini-flash-latest',
    GEMINI_EMBED_MODEL: process.env.GEMINI_EMBED_MODEL || 'gemini-embedding-001',
    DRHP_AUTO_DAILY_LIMIT: Number.isInteger(limit) && limit >= 0 ? Math.min(limit, 200) : 5,
    DRHP_ONDEMAND_DAILY_LIMIT: (() => {
      const n = Number(process.env.DRHP_ONDEMAND_DAILY_LIMIT);
      return Number.isInteger(n) && n >= 0 ? Math.min(n, 500) : 20;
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
