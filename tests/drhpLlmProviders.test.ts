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

import { generateJson } from '@/lib/services/drhp/llm';
import { resetOpenAiState, toStrictSchema } from '@/lib/services/drhp/openai';
import { AiQuotaError } from '@/lib/services/drhp/config';

const Schema = z.object({ score: z.number(), note: z.string().nullable(), parts: z.array(z.object({ name: z.string(), page: z.number().nullable() })).optional() });
const Simple = z.object({ score: z.number(), note: z.string().nullable() });

const reply = (obj: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...headers } });
const ok = (data: unknown) =>
  reply({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(data) }] }] });

describe('DRHP LLM providers (OpenAI first, Gemini fallback)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    geminiCalls.n = 0;
    geminiCalls.fail = null;
    resetOpenAiState();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    delete process.env.OPENAI_API_KEY;
    delete process.env.DRHP_LLM_PROVIDER;
    process.env.OPENAI_ANALYSIS_MODEL = 'gpt-test-strong';
    process.env.OPENAI_FAST_MODEL = 'gpt-test-fast';
  });
  afterEach(() => vi.unstubAllGlobals());

  const call = (extra: Record<string, unknown> = {}) => {
    const used: string[] = [];
    return {
      used,
      run: () => generateJson({ schema: Simple, system: 's', prompt: 'p', attemptsPerModel: 2, onModelUsed: (m) => used.push(m), ...extra }),
    };
  };

  it('without an OpenAI key uses Gemini only (unchanged behaviour)', async () => {
    const c = call();
    expect(await c.run()).toEqual({ score: 1, note: 'from gemini' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(c.used).toEqual(['gemini-flash-lite-latest']);
  });

  it('with a key calls OpenAI first with a strict json_schema and reports the model', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-not-real';
    fetchMock.mockResolvedValueOnce(ok({ score: 9, note: null }));
    const c = call();
    expect(await c.run()).toEqual({ score: 9, note: null });
    expect(geminiCalls.n).toBe(0);
    expect(c.used).toEqual(['openai:gpt-test-strong']);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test-not-real');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('gpt-test-strong');
    expect(body.text.format).toMatchObject({ type: 'json_schema', strict: true });
    expect(body.text.format.schema.additionalProperties).toBe(false);
    expect(body.text.format.schema.required).toEqual(['score', 'note']);
  });

  it('uses the fast model for the fast tier', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-not-real';
    fetchMock.mockResolvedValueOnce(ok({ score: 2, note: 'x' }));
    const c = call({ tier: 'fast' });
    await c.run();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('gpt-test-fast');
    expect(c.used).toEqual(['openai:gpt-test-fast']);
  });

  it('falls back to Gemini when OpenAI billing quota is exhausted', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-not-real';
    fetchMock.mockImplementation(async () => reply({ error: { code: 'credit_balance_exhausted', type: 'insufficient_quota', message: 'x' } }, 429));
    const c = call();
    expect((await c.run()).note).toBe('from gemini');
    expect(fetchMock).toHaveBeenCalledTimes(2); // strong model, then fast model; no retries on billing errors
    expect(c.used).toEqual(['gemini-flash-lite-latest']);
  });

  it('retries server errors, then falls back to Gemini', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-not-real';
    fetchMock.mockImplementation(async () => reply({ error: { message: 'overloaded' } }, 503, { 'retry-after': '0' }));
    const c = call();
    expect((await c.run()).note).toBe('from gemini');
    expect(fetchMock).toHaveBeenCalledTimes(4); // 2 attempts x 2 models
  });

  it('disables OpenAI after a rejected key and goes straight to Gemini afterwards', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-not-real';
    fetchMock.mockImplementation(async () => reply({ error: { message: 'bad key' } }, 401));
    await call().run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await call().run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(geminiCalls.n).toBe(2);
  });

  it('moves on when OpenAI returns output that does not match the schema', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-not-real';
    fetchMock.mockResolvedValueOnce(ok({ wrong: true })).mockResolvedValueOnce(ok({ score: 5, note: 'fast' }));
    const c = call();
    expect(await c.run()).toEqual({ score: 5, note: 'fast' });
    expect(c.used).toEqual(['openai:gpt-test-fast']);
  });

  it('reports quota when both providers are out of quota', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-not-real';
    fetchMock.mockImplementation(async () => reply({ error: { code: 'project_spend_limit_exceeded' } }, 429));
    geminiCalls.fail = new AiQuotaError('Gemini');
    await expect(call().run()).rejects.toBeInstanceOf(AiQuotaError);
  });

  it('DRHP_LLM_PROVIDER=gemini ignores the OpenAI key', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-not-real';
    process.env.DRHP_LLM_PROVIDER = 'gemini';
    await call().run();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Strict schema conversion for OpenAI', () => {
  it('closes every object and requires every property (nullable stays nullable)', () => {
    const s = toStrictSchema(z.toJSONSchema(Schema, { target: "draft-7" })) as { additionalProperties: boolean; required: string[]; $schema?: string; properties: { parts: { items: { additionalProperties: boolean; required: string[] } }; note: unknown } };
    expect(s.additionalProperties).toBe(false);
    expect(s.required).toEqual(['score', 'note', 'parts']);
    expect(s.$schema).toBeUndefined();
    const item = s.properties.parts.items;
    expect(item.additionalProperties).toBe(false);
    expect(item.required).toEqual(['name', 'page']);
    expect(JSON.stringify(s.properties.note)).toContain('null');
  });
});
