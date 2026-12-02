import { describe, it, expect, vi, beforeEach } from 'vitest';

const gemini = vi.hoisted(() => ({ reply: null as unknown, fail: false }));
vi.mock('@/lib/services/drhp/gemini', () => ({
  generateJson: vi.fn(async () => {
    if (gemini.fail) throw new Error('503 high demand');
    return gemini.reply;
  }),
  embedTexts: vi.fn(),
  EMBEDDING_DIMENSIONS: 768,
}));

import { AiTradingPredictionService, InsufficientPriceDataError, MIN_BARS } from '@/lib/services/ai-trading-prediction.service';
import { POST } from '@/app/api/market/ai-prediction/route';
import { createSession } from '@/lib/security/session';

const series = (n: number, start: number, step: number, volume?: number) =>
  Array.from({ length: n }, (_, i) => {
    const c = start + i * step;
    return { time: `t${i}`, open: c - step / 2, high: c + 1, low: c - 1, close: c, ...(volume ? { volume } : {}) };
  });

describe('AI technical analysis service', () => {
  beforeEach(() => {
    gemini.reply = null;
    gemini.fail = false;
    process.env.GEMINI_API_KEY = 'test-key';
  });

  it('refuses to analyse without enough real price history (no invented price)', async () => {
    await expect(AiTradingPredictionService.analyzeStock({ symbol: 'ABC', candles: series(MIN_BARS - 1, 100, 1) })).rejects.toBeInstanceOf(
      InsufficientPriceDataError
    );
    await expect(AiTradingPredictionService.analyzeStock({ symbol: 'ABC' })).rejects.toThrow(/Not enough price history/);
  });

  it('uses the last close when no price is given and never assumes volume', async () => {
    const { prediction, aiNarrative } = await AiTradingPredictionService.analyzeStock({ symbol: 'ABC', candles: series(30, 100, 1) });
    expect(aiNarrative).toBe('not-requested');
    expect(prediction.currentPrice).toBe(129);
    expect(prediction.technicalTelemetry.volumeRatio).toBe(1);
    expect(prediction.technicalTelemetry.volumeTrend).toBe('Normal');
    expect(prediction.engineModel).toMatch(/rule-based/);
  });

  it('derives the signal and conviction from how many indicators agree', async () => {
    const up = (await AiTradingPredictionService.analyzeStock({ symbol: 'UP', candles: series(60, 100, 1, 1000) })).prediction;
    expect(['BUY', 'STRONG BUY', 'TRIM / TAKE PROFIT']).toContain(up.signal);
    expect(up.convictionScore).toBeGreaterThanOrEqual(40);
    expect(up.convictionScore).toBeLessThanOrEqual(90);

    const down = (await AiTradingPredictionService.analyzeStock({ symbol: 'DN', candles: series(60, 200, -1, 1000) })).prediction;
    expect(['SELL / AVOID', 'HOLD / ACCUMULATE']).toContain(down.signal);
    expect(down.trendDirection).not.toBe('BULLISH');
  });

  it('keeps the rule-based result when the Gemini review is inconsistent or unavailable', async () => {
    const candles = series(40, 100, 1, 1000);
    gemini.reply = {
      signal: 'BUY', convictionScore: 70, trendDirection: 'BULLISH', actionSummary: 'x',
      entryRangeLow: 138, entryRangeHigh: 140, target1: 120, target2: null, stopLoss: 150, // targets below price: inconsistent
      riskRewardRatio: '1 : 2', triggerCondition: 'x', riskManagementNote: 'x', priceActionNarrative: 'x',
      confluenceFactors: [], riskFactors: [], verdict: 'x',
    };
    const bad = await AiTradingPredictionService.analyzeStock({ symbol: 'ABC', candles }, { useAi: true });
    expect(bad.aiNarrative).toBe('unavailable');
    expect(bad.prediction.engineModel).toMatch(/rule-based/);

    gemini.fail = true;
    const down = await AiTradingPredictionService.analyzeStock({ symbol: 'ABC', candles }, { useAi: true });
    expect(down.aiNarrative).toBe('unavailable');

    gemini.fail = false;
    gemini.reply = { ...(gemini.reply as object), target1: 150, target2: 160, stopLoss: 130 };
    const good = await AiTradingPredictionService.analyzeStock({ symbol: 'ABC', candles }, { useAi: true });
    expect(good.aiNarrative).toBe('included');
    expect(good.prediction.tradeSetup.target1).toBe(150);
    expect(good.prediction.engineModel).toMatch(/review of rule-based indicators/);
  });
});

describe('POST /api/market/ai-prediction', () => {
  const req = (body: unknown, cookie?: string) =>
    new Request('http://localhost/api/market/ai-prediction', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });

  it('still requires sign-in', async () => {
    expect((await POST(req({ symbol: 'ABC', candles: series(30, 100, 1) }))).status).toBe(401);
  });

  it('explains when there is not enough price history', async () => {
    const { token } = await createSession('usr_ret_02', false);
    const res = await POST(req({ symbol: 'ABC', candles: series(5, 100, 1) }, `ipolens_session=${token}`));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/Not enough price history/);
  });
});
