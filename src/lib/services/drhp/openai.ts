import { z } from 'zod';
import { AiQuotaError, env } from './config';

/**
 * OpenAI Responses API client for schema-constrained JSON (no SDK dependency).
 *
 * The same zod schemas the Gemini path uses are sent as a strict `json_schema`, and the answer is
 * validated with zod again. The API key is only ever sent in the Authorization header.
 */

/** Billing / spend limits: retrying will not help (docs: HTTP 429 with these codes). */
const QUOTA_CODES = new Set([
  'insufficient_quota',
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
  'billing_hard_limit_reached',
]);

export class OpenAiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly retryable: boolean,
    public readonly retryAfterMs: number | null = null
  ) {
    super(message);
    this.name = 'OpenAiError';
  }
}

/** Set after a 401/403 so the process stops calling OpenAI with a bad key (until restart). */
let disabledReason: string | null = null;

export function openAiAvailable(): boolean {
  return Boolean(env().OPENAI_API_KEY) && !disabledReason;
}

/** Test seam. */
export function resetOpenAiState(): void {
  disabledReason = null;
}

type JsonSchema = Record<string, unknown>;

/**
 * Makes a JSON schema acceptable to OpenAI strict mode: every object closes with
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
    const isObject = out.type === 'object' || (Array.isArray(out.type) && (out.type as unknown[]).includes('object')) || 'properties' in out;
    if (isObject && out.properties && typeof out.properties === 'object') {
      out.additionalProperties = false;
      out.required = Object.keys(out.properties as Record<string, unknown>);
    }
    return out;
  };
  return visit(schema) as JsonSchema;
}

interface ResponsesReply {
  status?: string;
  incomplete_details?: { reason?: string } | null;
  output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string; refusal?: string }> }>;
  output_text?: string;
  error?: { message?: string; code?: string; type?: string } | null;
}

function outputText(r: ResponsesReply): string {
  if (typeof r.output_text === 'string' && r.output_text) return r.output_text;
  const parts: string[] = [];
  for (const item of r.output || []) {
    if (item.type !== 'message') continue;
    for (const c of item.content || []) {
      if (c.type === 'output_text' && typeof c.text === 'string') parts.push(c.text);
      if (c.type === 'refusal') throw new OpenAiError(`OpenAI refused: ${c.refusal || 'no reason'}`, 200, false);
    }
  }
  return parts.join('');
}

/** One OpenAI call. Throws AiQuotaError (billing), OpenAiError (retryable or not) or a zod error. */
export async function generateJsonOpenAI<T extends z.ZodTypeAny>(opts: {
  schema: T;
  system: string;
  prompt: string;
  model: string;
  tier: 'analysis' | 'fast';
  timeoutMs?: number;
}): Promise<z.infer<T>> {
  const cfg = env();
  if (!cfg.OPENAI_API_KEY) throw new OpenAiError('OpenAI is not configured (OPENAI_API_KEY).', 0, false);
  if (disabledReason) throw new OpenAiError(disabledReason, 401, false);

  let res: Response;
  try {
    res = await fetch(`${cfg.OPENAI_BASE_URL}/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.OPENAI_API_KEY}` },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
      body: JSON.stringify({
        model: opts.model,
        instructions: opts.system,
        input: opts.prompt,
        reasoning: { effort: opts.tier === 'analysis' ? cfg.OPENAI_REASONING_EFFORT : 'low' },
        max_output_tokens: 25_000,
        store: false,
        text: {
          format: {
            type: 'json_schema',
            name: 'drhp_result',
            strict: true,
            schema: toStrictSchema(z.toJSONSchema(opts.schema, { target: 'draft-7' })),
          },
        },
      }),
    });
  } catch (err) {
    // Network failure or our timeout: worth another try.
    throw new OpenAiError(`OpenAI request failed: ${(err as Error).name || 'network error'}`, 0, true);
  }

  const body = (await res.json().catch(() => ({}))) as ResponsesReply;
  if (!res.ok) {
    const code = body.error?.code || '';
    const type = body.error?.type || '';
    if (res.status === 401 || res.status === 403) {
      disabledReason = `OpenAI rejected the API key (HTTP ${res.status}); using Gemini instead.`;
      console.warn(`[openai] ${disabledReason}`);
      throw new OpenAiError(disabledReason, res.status, false);
    }
    if (res.status === 429 && (QUOTA_CODES.has(code) || QUOTA_CODES.has(type))) throw new AiQuotaError('OpenAI');
    const retryAfter = Number(res.headers.get('retry-after'));
    const retryable = res.status === 429 || res.status >= 500;
    throw new OpenAiError(
      `OpenAI HTTP ${res.status}${code ? ` (${code})` : ''}`,
      res.status,
      retryable,
      Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 20_000) : null
    );
  }
  if (body.status === 'incomplete') {
    throw new OpenAiError(`OpenAI response incomplete (${body.incomplete_details?.reason || 'unknown'})`, 200, false);
  }
  const text = outputText(body);
  if (!text) throw new OpenAiError('OpenAI returned an empty response.', 200, true);
  return opts.schema.parse(JSON.parse(text));
}
