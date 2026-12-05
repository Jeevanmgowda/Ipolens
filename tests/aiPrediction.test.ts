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

import {
  AiTradingPredictionService,
  InsufficientPriceDataError,
  LIMITED_DATA_MAX_CONVICTION,
  MACD_MIN_BARS,
  MIN_BARS,
  calculateMACD,
} from '@/lib/services/ai-trading-prediction.service';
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
    expect(prediction.technicalTelemetry.volumeRatio).toBeNull();
    expect(prediction.technicalTelemetry.volumeTrend).toBe('No volume data');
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
    expect(good.prediction.engineModel).toMatch(/Gemini/);
  });
});

describe('indicator accuracy and data quality', () => {
  it('computes MACD with a real 9-period signal line (matches a reference calculation)', () => {
    const closes = Array.from({ length: 60 }, (_, i) => 100 + 10 * Math.sin(i / 5) + i * 0.3);
    const ema = (v: number[], p: number) => {
      const k = 2 / (p + 1);
      let e = v.slice(0, p).reduce((a, b) => a + b, 0) / p;
      const out = [e];
      for (let i = p; i < v.length; i++) out.push((e = v[i] * k + e * (1 - k)));
      return out;
    };
    const slow = ema(closes, 26);
    const fast = ema(closes, 12).slice(14);
    const line = slow.map((s, i) => fast[i] - s);
    const signal = ema(line, 9);
    const macd = calculateMACD(closes)!;
    expect(macd.macdLine).toBeCloseTo(line[line.length - 1], 2);
    expect(macd.signalLine).toBeCloseTo(signal[signal.length - 1], 2);
    // The old shortcut made the signal line a fixed 82% of the MACD line.
    expect(macd.signalLine).not.toBeCloseTo(macd.macdLine * 0.82, 2);
  });

  it('flags a crossover only when the histogram changes sign', () => {
    // Falls for 40 bars, then rises for 30: exactly one bar should report the bullish crossover.
    const downThenUp = [...Array.from({ length: 40 }, (_, i) => 120 - i * 0.5), ...Array.from({ length: 30 }, (_, i) => 101 + i * 1.5)];
    const trends = downThenUp.map((_, i) => calculateMACD(downThenUp.slice(0, i + 1))?.trend);
    expect(trends.filter((t) => t === 'Bullish Crossover')).toHaveLength(1);
    expect(trends.filter((t) => t === 'Bearish Crossover')).toHaveLength(0);
    expect(trends.at(-1)).not.toBe('Bullish Crossover');
    const steadyUp = Array.from({ length: 60 }, (_, i) => 100 + i * i * 0.05);
    expect(calculateMACD(steadyUp)?.trend).toBe('Bullish Expansion');
  });

  it('leaves MACD and SMA 50 out (instead of inventing them) when there are too few bars', async () => {
    const { prediction } = await AiTradingPredictionService.analyzeStock({ symbol: 'NEW', candles: series(MACD_MIN_BARS - 1, 100, 1, 1000) });
    const t = prediction.technicalTelemetry;
    expect(t.macd).toBeNull();
    expect(t.emaStructure.sma50).toBeNull();
    expect(t.dataQuality.level).toBe('Limited');
    expect(t.dataQuality.notes.join(' ')).toMatch(/MACD needs 35 bars/);
    expect(prediction.convictionScore).toBeLessThanOrEqual(LIMITED_DATA_MAX_CONVICTION);
    expect(prediction.institutionalAnalysis.riskFactors.join(' ')).toMatch(/MACD needs/);
  });

  it('marks close-only charts and skips candle shapes', async () => {
    const closes = series(60, 100, 1, 1000).map((c) => ({ ...c, open: c.close, high: c.close, low: c.close }));
    const t = (await AiTradingPredictionService.analyzeStock({ symbol: 'CLS', candles: closes })).prediction.technicalTelemetry;
    expect(t.dataQuality.closeOnly).toBe(true);
    expect(t.dataQuality.level).toBe('Limited');
    expect(t.detectedPattern).not.toMatch(/Hammer/);
  });

  it('reports good data quality with 50+ full candles and volume', async () => {
    const { prediction } = await AiTradingPredictionService.analyzeStock({ symbol: 'OK', candles: series(60, 100, 1, 1000) });
    const t = prediction.technicalTelemetry;
    expect(t.dataQuality).toMatchObject({ level: 'Good', notes: [], closeOnly: false, hasVolume: true });
    expect(t.macd).not.toBeNull();
    expect(t.emaStructure.sma50).toBe(134.5); // closes 110..159
    expect(t.volumeRatio).toBe(1);
  });

  it('caps the Gemini conviction when data is limited', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    gemini.fail = false;
    gemini.reply = {
      signal: 'BUY', convictionScore: 95, trendDirection: 'BULLISH', actionSummary: 'x',
      entryRangeLow: 128, entryRangeHigh: 129, target1: 135, target2: 140, stopLoss: 125,
      riskRewardRatio: '1 : 2', triggerCondition: 'x', riskManagementNote: 'x', priceActionNarrative: 'x',
      confluenceFactors: [], riskFactors: ['model risk'], verdict: 'x',
    };
    const r = await AiTradingPredictionService.analyzeStock({ symbol: 'NEW', candles: series(30, 100, 1) }, { useAi: true });
    expect(r.aiNarrative).toBe('included');
    expect(r.prediction.convictionScore).toBe(LIMITED_DATA_MAX_CONVICTION);
    expect(r.prediction.institutionalAnalysis.riskFactors).toContain('No volume data for this chart.');
    expect(r.prediction.institutionalAnalysis.riskFactors).toContain('model risk');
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
