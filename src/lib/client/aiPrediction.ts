'use client';

import type { AiStockPrediction } from '@/types/ai-prediction';

export interface PredictionCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

/** Fewer bars than this cannot support RSI(14)/EMA/MACD; the server enforces the same minimum. */
export const MIN_PREDICTION_BARS = 15;

/**
 * Calls /api/market/ai-prediction and turns every failure into a message the panel can show
 * (it used to fail silently, so "Analyze with AI" looked broken).
 */
export async function requestAiPrediction(body: {
  symbol: string;
  companyName?: string;
  timeframe?: string;
  currentPrice?: number | null;
  candles: PredictionCandle[];
}): Promise<{ prediction: AiStockPrediction | null; error: string | null }> {
  const candles = body.candles.filter((c) => Number.isFinite(c.close) && c.close > 0);
  if (candles.length < MIN_PREDICTION_BARS) {
    return {
      prediction: null,
      error: `Not enough price history yet (${candles.length} bars, at least ${MIN_PREDICTION_BARS} needed). Try a longer timeframe, or wait for more trading sessions.`,
    };
  }
  try {
    const res = await fetch('/api/market/ai-prediction', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: body.symbol,
        companyName: body.companyName || body.symbol,
        timeframe: body.timeframe,
        ...(body.currentPrice && body.currentPrice > 0 ? { currentPrice: body.currentPrice } : {}),
        candles: candles.slice(-1000).map((c) => ({
          time: String(c.time).slice(0, 40),
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          ...(c.volume && c.volume > 0 ? { volume: c.volume } : {}),
        })),
      }),
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.success && json.data) return { prediction: json.data, error: null };
    if (res.status === 401) return { prediction: null, error: 'Sign in to use the AI technical analysis.' };
    return { prediction: null, error: json?.error || `The analysis could not be generated (HTTP ${res.status}).` };
  } catch {
    return { prediction: null, error: 'Network error while generating the analysis. Please try again.' };
  }
}
