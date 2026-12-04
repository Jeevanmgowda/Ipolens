import { SmartWebSocketV2, type SmartTick } from 'smartapi-javascript';
import { redis } from '../src/lib/redis';
import { SymbolTokenService } from '../src/lib/services/symbol-token.service';

export interface MarketFeedWorkerOptions {
  clientCode?: string;
  feedToken?: string;
  apiKey?: string;
  tokens?: string[];
}

/**
 * Background worker that connects to Angel One SmartAPI WebSocket V2, subscribes to listing-day
 * tokens, caches LTP in Redis and publishes ticks. It needs real credentials: without them, or if
 * the connection fails, it publishes nothing (it never invents prices).
 */
export function startLivePriceWorker(
  clientCode = process.env.ANGEL_ONE_CLIENT_CODE,
  feedToken = process.env.ANGEL_ONE_FEED_TOKEN,
  apiKey = process.env.ANGEL_ONE_API_KEY,
  customTokens?: string[]
): SmartWebSocketV2 | null {
  if (!clientCode || !feedToken || !apiKey) {
    console.warn('[MarketFeedWorker] ANGEL_ONE_CLIENT_CODE, ANGEL_ONE_FEED_TOKEN and ANGEL_ONE_API_KEY are required; worker not started.');
    return null;
  }

  const tokensToSubscribe = customTokens && customTokens.length > 0
    ? customTokens
    : SymbolTokenService.getAllTokens().slice(0, 10);

  console.log(`[MarketFeedWorker] Initializing with ${tokensToSubscribe.length} tokens...`);

  let ws: SmartWebSocketV2;
  try {
    ws = new SmartWebSocketV2({
      jwttoken: feedToken,
      apikey: apiKey,
      clientcode: clientCode,
      feedtype: 'order_feed',
    });
  } catch (err) {
    console.warn('[MarketFeedWorker] SmartWebSocketV2 initialization failed:', (err as Error).message);
    return null;
  }

  ws.connect()
    .then(() => {
      console.log('[MarketFeedWorker] Connected to Angel One WebSocket V2.');
      // Mode 1: LTP, Mode 2: Quote, Mode 3: SnapQuote
      ws.fetchData({
        correlationID: 'ipolens_feed_01',
        action: 1, // 1: Subscribe
        mode: 1, // LTP mode
        exchangeType: 1, // 1: NSE Equity
        tokens: tokensToSubscribe,
      });
    })
    .catch((err: unknown) => {
      console.warn('[MarketFeedWorker] WebSocket connect failed; no ticks will be published:', (err as Error).message);
    });

  ws.on('tick', async (data: SmartTick) => {
    try {
      const { token, last_traded_price } = data;
      if (token && last_traded_price) {
        const ltp = (Number(last_traded_price) / 100).toFixed(2);
        const mapping = SymbolTokenService.getSymbolByToken(String(token));
        const symbol = mapping ? mapping.symbol : String(token);

        // 1. Cache in Redis for sub-second retrieval
        await redis.set(`quote:${token}`, ltp, 'EX', 3600);
        await redis.set(`ipo:live:${symbol}`, JSON.stringify({ symbol, token, ltp, timestamp: Date.now() }), 'EX', 3600);

        // 2. Publish to client-facing pub/sub channel
        await redis.publish('market-ticks', JSON.stringify({ token, symbol, ltp: parseFloat(ltp), timestamp: Date.now() }));
      }
    } catch (err) {
      console.error('[MarketFeedWorker] Error handling tick:', err);
    }
  });

  ws.on('error', (err: SmartTick) => {
    console.warn('[MarketFeedWorker] WebSocket error:', (err as { message?: string }).message);
  });

  return ws;
}

export function stopLivePriceWorker(ws: SmartWebSocketV2 | null) {
  ws?.close();
}
