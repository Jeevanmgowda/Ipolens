/**
 * For public market data every visitor polls: the CDN answers for 15 s, and for 30 s more while it
 * refreshes in the background. Browsers always ask the CDN. Never use it for per-user data, and
 * not for fallback data, which should be replaced as soon as the real source is back.
 */
export function sharedCache(healthy: boolean): { headers: Record<string, string> } {
  return { headers: { 'Cache-Control': healthy ? 'public, max-age=0, s-maxage=15, stale-while-revalidate=30' : 'no-store' } };
}
