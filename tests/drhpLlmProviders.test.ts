import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';

const geminiCalls = vi.hoisted(() => ({ n: 0, fail: null as null | Error }));
vi.mock('@/lib/services/drhp/gemini', () => ({
  generateJson: vi.fn(async (opts: { onModelUsed?: (m: string) => void }) => {
    geminiCalls.n++;
    if (geminiCalls.fail) throw geminiCalls.fail;
    opts.onModelUsed?.('gemini-flash-lite-latest');
    return { score: 1, note: 'from gemini' };
  }),
  embedTexts: vi.fn(),
  EMBEDDING_DIMENSIONS: 768,
}));

import { generateJson, maxExcerptsPerCall } from '@/lib/services/drhp/llm';
import { parseResetMs, resetGroqState, toStrictSchema } from '@/lib/services/drhp/groq';
import { AiQuotaError } from '@/lib/services/drhp/config';

const Simple = z.object({ score: z.number(), note: z.string().nullable() });
const Nested = z.object({ score: z.number(), parts: z.array(z.object({ name: z.string(), page: z.number().nullable() })).optional() });

const reply = (obj: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...headers } });
const ok = (data: unknown) => reply({ choices: [{ message: { content: JSON.stringify(data) }, finish_reason: 'stop' }] });

describe('DRHP LLM providers (Groq first, Gemini fallback)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    geminiCalls.n = 0;
    geminiCalls.fail = null;
    resetGroqState();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    delete process.env.GROQ_API_KEY;
    delete process.env.DRHP_LLM_PROVIDER;
    process.env.GROQ_ANALYSIS_MODEL = 'groq-strong';
    process.env.GROQ_FAST_MODEL = 'groq-fast';
  });
  afterEach(() => vi.unstubAllGlobals());

  const call = (extra: Record<string, unknown> = {}) => {
    const used: string[] = [];
    return {
      used,
      run: () => generateJson({ schema: Simple, system: 's', prompt: 'p', attemptsPerModel: 2, onModelUsed: (m) => used.push(m), ...extra }),
    };
  };
  const sentBody = (i = 0) => JSON.parse((fetchMock.mock.calls[i][1] as RequestInit).body as string);

  it('without a Groq key uses Gemini only (unchanged behaviour)', async () => {
    const c = call();
    expect(await c.run()).toEqual({ score: 1, note: 'from gemini' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(c.used).toEqual(['gemini-flash-lite-latest']);
    expect(maxExcerptsPerCall(14)).toBe(14);
  });

  it('with a key calls Groq first with a strict json_schema and reports the model', async () => {
    process.env.GROQ_API_KEY = 'gsk-test-not-real';
    fetchMock.mockImplementation(async () => ok({ score: 9, note: null }));
    const c = call();
    expect(await c.run()).toEqual({ score: 9, note: null });
    expect(geminiCalls.n).toBe(0);
    expect(c.used).toEqual(['groq:groq-strong']);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer gsk-test-not-real');
    const body = sentBody();
    expect(body.model).toBe('groq-strong');
    expect(body.response_format.type).toBe('json_schema');
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.response_format.json_schema.schema.additionalProperties).toBe(false);
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].role).toBe('user');
    expect(maxExcerptsPerCall(14)).toBeLessThan(14);
  });

  describe('auto routing with both keys', () => {
    beforeEach(() => {
      process.env.GROQ_API_KEY = 'gsk-test-not-real';
      process.env.GEMINI_API_KEY = 'gemini-test-not-real';
    });
    afterEach(() => {
      delete process.env.GEMINI_API_KEY;
    });

    it('sends extraction (analysis tier) to Gemini with the full excerpt budget', async () => {
      const c = call();
      expect(await c.run()).toEqual({ score: 1, note: 'from gemini' });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(maxExcerptsPerCall(14)).toBe(14);
    });

    it('keeps short jobs (fast tier) on Groq', async () => {
      fetchMock.mockImplementation(async () => ok({ score: 5, note: null }));
      const c = call({ tier: 'fast' });
      expect(await c.run()).toEqual({ score: 5, note: null });
      expect(geminiCalls.n).toBe(0);
      expect(c.used).toEqual(['groq:groq-fast']);
    });

    it('falls back to Groq when Gemini fails', async () => {
      geminiCalls.fail = new Error('503 high demand');
      fetchMock.mockImplementation(async () => ok({ score: 7, note: null }));
      const c = call();
      expect(await c.run()).toEqual({ score: 7, note: null });
      expect(c.used).toEqual(['groq:groq-strong']);
    });
  });

  it('uses the fast model with low reasoning for the fast tier', async () => {
    process.env.GROQ_API_KEY = 'gsk-test-not-real';
    fetchMock.mockImplementation(async () => ok({ score: 2, note: 'x' }));
    const c = call({ tier: 'fast' });
    await c.run();
    expect(sentBody().model).toBe('groq-fast');
    expect(sentBody().reasoning_effort).toBe('low');
    expect(c.used).toEqual(['groq:groq-fast']);
  });

  it('falls back to Gemini when the Groq daily cap is used up', async () => {
    process.env.GROQ_API_KEY = 'gsk-test-not-real';
    fetchMock.mockImplementation(async () =>
      reply({ error: { message: 'rate limit', code: 'rate_limit_exceeded' } }, 429, { 'x-ratelimit-remaining-requests': '0', 'retry-after': '3600' })
    );
    const c = call();
    expect(await c.run()).toEqual({ score: 1, note: 'from gemini' });
    expect(geminiCalls.n).toBe(1);
  });

  it('waits out a per-minute 429 and then succeeds on Groq', async () => {
    process.env.GROQ_API_KEY = 'gsk-test-not-real';
    fetchMock
      .mockImplementationOnce(async () =>
        reply({ error: { code: 'rate_limit_exceeded' } }, 429, { 'x-ratelimit-remaining-requests': '20', 'x-ratelimit-reset-tokens': '50ms' })
      )
      .mockImplementation(async () => ok({ score: 7, note: null }));
    const c = call();
    expect(await c.run()).toEqual({ score: 7, note: null });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(geminiCalls.n).toBe(0);
  }, 10_000);

  it('retries a 5xx, then falls back to Gemini', async () => {
    process.env.GROQ_API_KEY = 'gsk-test-not-real';
    fetchMock.mockImplementation(async () => reply({ error: { message: 'down' } }, 503));
    const c = call({ tier: 'fast' });
    expect(await c.run()).toEqual({ score: 1, note: 'from gemini' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  }, 10_000);

  it('a rejected key disables Groq for the process', async () => {
    process.env.GROQ_API_KEY = 'gsk-bad';
    fetchMock.mockImplementation(async () => reply({ error: { message: 'invalid key' } }, 401));
    expect(await call().run()).toEqual({ score: 1, note: 'from gemini' });
    expect(await call().run()).toEqual({ score: 1, note: 'from gemini' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('invalid output moves on to the next model', async () => {
    process.env.GROQ_API_KEY = 'gsk-test-not-real';
    fetchMock
      .mockImplementationOnce(async () => ok({ wrong: true }))
      .mockImplementation(async () => ok({ score: 5, note: 'fast' }));
    const c = call();
    expect(await c.run()).toEqual({ score: 5, note: 'fast' });
    expect(c.used).toEqual(['groq:groq-fast']);
  });

  it('runs Groq calls one at a time', async () => {
    process.env.GROQ_API_KEY = 'gsk-test-not-real';
    let inFlight = 0;
    let maxInFlight = 0;
    fetchMock.mockImplementation(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      inFlight--;
      return ok({ score: 3, note: null });
    });
    await Promise.all([call().run(), call().run(), call().run()]);
    expect(maxInFlight).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('throws AiQuotaError when both providers are out of quota', async () => {
    process.env.GROQ_API_KEY = 'gsk-test-not-real';
    fetchMock.mockImplementation(async () => reply({}, 429, { 'x-ratelimit-remaining-requests': '0' }));
    geminiCalls.fail = new AiQuotaError('Gemini');
    await expect(call().run()).rejects.toBeInstanceOf(AiQuotaError);
  });

  it('DRHP_LLM_PROVIDER=gemini ignores the Groq key', async () => {
    process.env.GROQ_API_KEY = 'gsk-test-not-real';
    process.env.DRHP_LLM_PROVIDER = 'gemini';
    expect(await call().run()).toEqual({ score: 1, note: 'from gemini' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('builds strict schemas and parses reset durations', () => {
    const s = toStrictSchema(z.toJSONSchema(Nested, { target: 'draft-7' })) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(s.additionalProperties).toBe(false);
    expect(s.required).toEqual(['score', 'parts']);
    expect(s.properties.parts.items.additionalProperties).toBe(false);
    expect(s.properties.parts.items.required).toEqual(['name', 'page']);
    expect(parseResetMs('7.66s')).toBe(7660);
    expect(parseResetMs('2m59.56s')).toBe(179_560);
    expect(parseResetMs('120ms')).toBe(120);
    expect(parseResetMs(null)).toBeNull();
  });
});
