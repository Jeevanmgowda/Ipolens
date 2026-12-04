/**
 * Simulated market data (USE_MOCK_MARKET_DATA=true) is an offline development aid only.
 * It is never enabled in production, whatever the environment says, so a stray flag can
 * not put invented prices, candles or IPOs in front of real users.
 */
export function isMockMarketDataEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.USE_MOCK_MARKET_DATA === 'true' && env.NODE_ENV !== 'production';
}

/** Synthetic fallback charts are allowed in unit tests and in explicit local mock mode only. */
export function syntheticChartsAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV === 'test' || isMockMarketDataEnabled(env);
}
