import { z } from 'zod';
import { AiQuotaError, env } from './config';

/**
 * Groq chat-completions client (OpenAI-compatible, no SDK) for schema-constrained JSON.
 *
 * - Strict `json_schema` structured output with the same zod schemas as the Gemini path, then
 *   validated with zod again.
 * - Built for the free tier (~8K tokens/min per model): calls run one at a time, the input is kept
 *   under GROQ_MAX_INPUT_TOKENS, and 429s wait for Groq's own retry-after / token reset.
 * - The API key is only ever sent in the Authorization header.
 */

export class GroqError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly retryable: boolean,
    public readonly retryAfterMs: number | null = null
  ) {
    super(message);
    this.name = 'GroqError';
  }
}

/** Set after a 401/403 so the process stops calling Groq with a bad key (until restart). */
let disabledReason: string | null = null;

export function groqAvailable(): boolean {
  return Boolean(env().GROQ_API_KEY) && !disabledReason;
}

/** Test seam. */
export function resetGroqState(): void {
  disabledReason = null;
  queue = Promise.resolve();
}

// One request at a time: the free tier's per-minute token budget is shared by all calls.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

/** Rough token estimate (≈4 characters per token for English prospectus text). */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

type JsonSchema = Record<string, unknown>;

/**
 * Makes a JSON schema acceptable to strict mode: every object closes with
 * additionalProperties:false and lists all its properties as required (nullable fields stay
 * nullable, so "unknown" can still be expressed as null).
 */
export function toStrictSchema(schema: unknown): JsonSchema {
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (!node || typeof node !== 'object') return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === '$schema') continue;
      out[k] = visit(v);
    }
    if (out.properties && typeof out.properties === 'object') {
      out.additionalProperties = false;
      out.required = Object.keys(out.properties as Record<string, unknown>);
    }
    return out;
  };
  return visit(schema) as JsonSchema;
}

/** Parses Groq's reset strings such as "7.66s", "2m59.56s", "120ms". */
export function parseResetMs(v: string | null): number | null {
  if (!v) return null;
  let ms = 0;
  let matched = false;
  for (const m of v.matchAll(/([\d.]+)(ms|h|m|s)/g)) {
    matched = true;
    const n = Number(m[1]);
    ms += m[2] === 'h' ? n * 3_600_000 : m[2] === 'm' ? n * 60_000 : m[2] === 's' ? n * 1000 : n;
  }
  return matched ? Math.ceil(ms) : null;
}

interface ChatReply {
  choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>;
  error?: { message?: string; type?: string; code?: string } | null;
}

/** One Groq call. Throws AiQuotaError (daily cap), GroqError (retryable or not) or a zod error. */
export function generateJsonGroq<T extends z.ZodTypeAny>(opts: {
  schema: T;
  system: string;
  prompt: string;
  model: string;
  tier: 'analysis' | 'fast';
  timeoutMs?: number;
}): Promise<z.infer<T>> {
  return serial(async () => {
    const cfg = env();
    if (!cfg.GROQ_API_KEY) throw new GroqError('Groq is not configured (GROQ_API_KEY).', 0, false);
    if (disabledReason) throw new GroqError(disabledReason, 401, false);

    // Keep the request inside the per-minute token budget: trim the tail of the excerpts.
    const budgetChars = cfg.GROQ_MAX_INPUT_TOKENS * 4 - opts.system.length;
    const prompt = opts.prompt.length > budgetChars ? `${opts.prompt.slice(0, Math.max(1000, budgetChars))}\n[excerpts truncated]` : opts.prompt;

    let res: Response;
    try {
      res = await fetch(`${cfg.GROQ_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.GROQ_API_KEY}` },
        signal: AbortSignal.timeout(opts.timeoutMs ?? 90_000),
        body: JSON.stringify({
          model: opts.model,
          // Groq recommends putting all instructions in the user turn for reasoning models.
          messages: [{ role: 'user', content: `${opts.system}\n\n${prompt}` }],
          reasoning_effort: opts.tier === 'analysis' ? cfg.GROQ_REASONING_EFFORT : 'low',
          include_reasoning: false,
          max_completion_tokens: 4096,
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'drhp_result',
              strict: true,
              schema: toStrictSchema(z.toJSONSchema(opts.schema, { target: 'draft-7' })),
            },
          },
        }),
      });
    } catch (err) {
      throw new GroqError(`Groq request failed: ${(err as Error).name || 'network error'}`, 0, true);
    }

    const body = (await res.json().catch(() => ({}))) as ChatReply;
    if (!res.ok) {
      const code = body.error?.code || body.error?.type || '';
      if (res.status === 401 || res.status === 403) {
        disabledReason = `Groq rejected the API key (HTTP ${res.status}); using Gemini instead.`;
        console.warn(`[groq] ${disabledReason}`);
        throw new GroqError(disabledReason, res.status, false);
      }
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('retry-after')) * 1000 || null;
        const reset = parseResetMs(res.headers.get('x-ratelimit-reset-tokens'));
        const remainingRequests = Number(res.headers.get('x-ratelimit-remaining-requests'));
        // Daily request cap used up: waiting a minute will not help.
        if (res.headers.has('x-ratelimit-remaining-requests') && remainingRequests === 0) throw new AiQuotaError('Groq');
        const wait = Math.min(Math.max(retryAfter ?? 0, reset ?? 0, 2000), 65_000);
        throw new GroqError(`Groq rate limit (HTTP 429${code ? `, ${code}` : ''})`, 429, true, wait);
      }
      // 413: request too large for this model/plan; 4xx: will not succeed on retry.
      const retryable = res.status >= 500 || res.status === 498;
      throw new GroqError(`Groq HTTP ${res.status}${code ? ` (${code})` : ''}`, res.status, retryable);
    }
    const text = body.choices?.[0]?.message?.content;
    if (!text) throw new GroqError('Groq returned an empty response.', 200, true);
    return opts.schema.parse(JSON.parse(text));
  });
}
