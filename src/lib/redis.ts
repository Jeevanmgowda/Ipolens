import Redis from 'ioredis';
import { EventEmitter } from 'events';

// In-memory fallback for environments without Redis configured or when Redis times out
class InMemoryRedisEmitter extends EventEmitter {
  private store = new Map<string, { value: string; expiry?: number }>();

  /** Clears every key (tests). */
  flushall(): 'OK' {
    this.store.clear();
    return 'OK';
  }

  async get(key: string): Promise<string | null> {
    const item = this.store.get(key);
    if (!item) return null;
    if (item.expiry && Date.now() > item.expiry) {
      this.store.delete(key);
      return null;
    }
    return item.value;
  }

  /** Supports the ioredis forms used in the app: set(k, v), set(k, v, 'EX'|'PX', n) and an optional trailing 'NX'. */
  async set(key: string, value: string, ...args: Array<string | number>): Promise<'OK' | null> {
    let expiry: number | undefined = undefined;
    for (let i = 0; i < args.length; i++) {
      const flag = String(args[i]).toUpperCase();
      const n = Number(args[i + 1]);
      if (flag === 'EX' && Number.isFinite(n)) expiry = Date.now() + n * 1000;
      if (flag === 'PX' && Number.isFinite(n)) expiry = Date.now() + n;
    }
    const nx = args.some((a) => String(a).toUpperCase() === 'NX');
    if (nx && (await this.get(key)) !== null) return null;
    this.store.set(key, { value, expiry });
    return 'OK';
  }

  async del(...keys: string[]): Promise<number> {
    let n = 0;
    for (const k of keys) if (this.store.delete(k)) n++;
    return n;
  }

  async incr(key: string): Promise<number> {
    const current = await this.get(key);
    const next = (Number(current) || 0) + 1;
    const expiry = this.store.get(key)?.expiry;
    this.store.set(key, { value: String(next), expiry });
    return next;
  }

  async expire(key: string, seconds: number): Promise<number> {
    const item = this.store.get(key);
    if (!item) return 0;
    item.expiry = Date.now() + seconds * 1000;
    return 1;
  }

  async publish(channel: string, message: string): Promise<number> {
    this.emit('message', channel, message);
    return 1;
  }

  async subscribe(channel: string, cb?: (err: Error | null, count?: number) => void): Promise<number> {
    if (cb) cb(null, 1);
    return 1;
  }

  async unsubscribe(channel: string): Promise<number> {
    return 1;
  }

  async quit(): Promise<'OK'> {
    this.removeAllListeners();
    return 'OK';
  }

  async disconnect(): Promise<void> {
    this.removeAllListeners();
  }
}

// Global in-memory singleton fallback
const memoryEmitter = new InMemoryRedisEmitter();
/**
 * The in-memory fallback, typed as a Redis client: it implements the subset of commands this app
 * uses (get/set/del/incr/expire/publish/subscribe and events), so callers need no special case.
 */
export const globalMemoryFallback = memoryEmitter as unknown as Redis;
// One 'message' listener per open SSE stream (capped at 500 in the stream route).
memoryEmitter.setMaxListeners(0);

let singletonClient: Redis | null = null;
let isRedisCircuitOpen = false;
let redisCircuitCooldownUntil = 0;
let hasLoggedWarning = false;

function cleanRedisUrl(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  let url = rawUrl.trim();
  if (url.startsWith('redis-cli')) {
    const match = url.match(/-u\s+([^\s]+)/);
    if (match) url = match[1];
  }
  if (url.startsWith('redis://') && url.includes('.upstash.io')) {
    url = url.replace('redis://', 'rediss://');
  }

  const isPlaceholder =
    !url ||
    url.includes('your_token') ||
    url.includes('your_redis') ||
    url.includes('YOUR_PASSWORD') ||
    url.includes('YOUR_HOST');

  return isPlaceholder ? null : url;
}

export function getRedisClient(): Redis {
  if (process.env.NODE_ENV === 'test') {
    return globalMemoryFallback;
  }

  // If circuit breaker is open, immediately return memory fallback without trying
  const now = Date.now();
  if (isRedisCircuitOpen) {
    if (now < redisCircuitCooldownUntil) {
      return globalMemoryFallback;
    }
    // Cooldown elapsed, allow one cautious attempt
    isRedisCircuitOpen = false;
  }

  if (singletonClient) {
    return singletonClient;
  }

  const url = cleanRedisUrl(process.env.UPSTASH_REDIS_URL || process.env.REDIS_URL);
  if (!url || (!url.startsWith('redis://') && !url.startsWith('rediss://'))) {
    singletonClient = globalMemoryFallback;
    return globalMemoryFallback;
  }

  try {
    const client = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      enableOfflineQueue: false,
      retryStrategy: (times) => {
        if (times >= 2) {
          // Trip circuit breaker on repeated failure
          isRedisCircuitOpen = true;
          redisCircuitCooldownUntil = Date.now() + 60000;
          return null; // Stop retrying
        }
        return 1000;
      },
    });

    client.on('error', (err: Error) => {
      // Trip circuit breaker immediately on network timeout or connection refused
      isRedisCircuitOpen = true;
      redisCircuitCooldownUntil = Date.now() + 60000;

      if (!hasLoggedWarning) {
        console.warn(`[Redis] Connection notice: ${err.message}. Seamlessly using in-memory store fallback.`);
        hasLoggedWarning = true;
      }

      try {
        client.disconnect(false);
      } catch {
        // ignore
      }
      singletonClient = globalMemoryFallback;
    });

    client.on('connect', () => {
      isRedisCircuitOpen = false;
      hasLoggedWarning = false;
    });

    singletonClient = client;
    return client;
  } catch (err) {
    isRedisCircuitOpen = true;
    redisCircuitCooldownUntil = Date.now() + 60000;
    if (!hasLoggedWarning) {
      console.warn(`[Redis] Initialization notice: ${(err as Error).message}. Using in-memory fallback.`);
      hasLoggedWarning = true;
    }
    singletonClient = globalMemoryFallback;
    return globalMemoryFallback;
  }
}

let subscriberClient: Redis | null = null;

/**
 * Dedicated connection for Pub/Sub. An ioredis connection in subscriber mode
 * rejects normal commands, so subscribing on the shared client would break
 * caching and rate limiting for the whole app.
 */
export function getRedisSubscriber(): Redis {
  const base = getRedisClient();
  if (base === globalMemoryFallback || typeof base?.duplicate !== 'function') {
    return globalMemoryFallback;
  }
  if (!subscriberClient) {
    subscriberClient = base.duplicate();
    subscriberClient.setMaxListeners?.(0);
    subscriberClient.on('error', () => {
      // The shared client's handler logs connection problems; avoid crashing here.
    });
  }
  return subscriberClient;
}

export const redis = getRedisClient();
export default redis;
