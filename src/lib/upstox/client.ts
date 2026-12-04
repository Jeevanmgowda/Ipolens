import {
  getUpstoxMarketToken,
  getUpstoxUserToken,
  invalidateDailyToken,
  type ResolvedUpstoxToken,
} from './token';

export const UPSTOX_API_BASE = 'https://api.upstox.com';

export class UpstoxTokenUnavailableError extends Error {
  constructor(message = 'No usable Upstox token. Set UPSTOX_ANALYTICS_TOKEN or log in at /api/auth/upstox.') {
    super(message);
    this.name = 'UpstoxTokenUnavailableError';
  }
}

export interface UpstoxFetchOptions {
  /** `market` prefers the Analytics Token; `user` uses only the daily OAuth token. */
  scope?: 'market' | 'user';
  timeoutMs?: number;
  /** Retries for 429 / 5xx responses (default 2). */
  maxRetries?: number;
  /** Use this token instead of resolving one (no 401 re-resolve). */
  tokenOverride?: string;
  init?: Omit<RequestInit, 'signal'>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function retryDelayMs(res: Response, attempt: number): number {
  const header = res.headers.get('retry-after');
  if (header) {
    const secs = Number(header);
    if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 5000);
  }
  const base = 250 * 2 ** attempt;
  return base + Math.floor(Math.random() * base * 0.5);
}

function resolve(scope: 'market' | 'user'): Promise<ResolvedUpstoxToken> {
  return scope === 'user' ? getUpstoxUserToken() : getUpstoxMarketToken();
}

/**
 * fetch() for Upstox APIs: injects the right token, enforces a timeout, backs off on
 * 429 / 5xx, and on a 401 for a daily token drops it and retries once with whatever
 * token is current (e.g. one a fresh login stored in Redis / Postgres).
 *
 * Throws UpstoxTokenUnavailableError when no token exists, so callers can keep their
 * existing mock / Yahoo / NSE fallbacks.
 */
export async function upstoxFetch(url: string, options: UpstoxFetchOptions = {}): Promise<Response> {
  const { scope = 'market', timeoutMs = 4000, maxRetries = 2, tokenOverride, init = {} } = options;
  const fullUrl = url.startsWith('http') ? url : `${UPSTOX_API_BASE}${url}`;

  let resolved: ResolvedUpstoxToken = tokenOverride
    ? { token: tokenOverride.trim(), kind: 'daily', source: 'none' }
    : await resolve(scope);
  if (!resolved.token) throw new UpstoxTokenUnavailableError();

  let reauthed = false;
  let attempt = 0;

  for (;;) {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    headers.set('Authorization', `Bearer ${resolved.token}`);

    const res = await fetch(fullUrl, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });

    // Only a 401 from a market-data endpoint proves the token itself is bad. User-scoped
    // endpoints (e.g. /user/profile) also return 401 for valid extended/read-only tokens, and
    // rejecting the token there would switch off all market data until a restart.
    if (res.status === 401 && scope === 'market' && !reauthed && !tokenOverride && resolved.kind === 'daily') {
      reauthed = true;
      await invalidateDailyToken(resolved.token);
      const next = await resolve(scope);
      if (next.token && next.token !== resolved.token) {
        await res.body?.cancel().catch(() => {});
        resolved = next;
        continue;
      }
      return res;
    }

    if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
      const delay = retryDelayMs(res, attempt);
      attempt += 1;
      await res.body?.cancel().catch(() => {});
      await sleep(delay);
      continue;
    }

    return res;
  }
}

/** True when a market-data token (analytics or daily) is available. */
export async function hasUpstoxMarketToken(): Promise<boolean> {
  return Boolean((await getUpstoxMarketToken()).token);
}
