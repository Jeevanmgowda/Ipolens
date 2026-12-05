import { getRedisClient } from '@/lib/redis';
import { REGISTRARS } from '@/lib/registrars';
import { todayIst } from '@/lib/repositories/ipo.repository';

/**
 * Registrar health metrics (allotment-checker plan, phase 7): per registrar and per IST day,
 * counts of automatic lookups by outcome plus total latency, kept in Redis for 14 days.
 * Best effort: a metrics failure never affects a lookup.
 */

export type HealthOutcome = 'success' | 'failure' | 'skipped';

const TTL_SECONDS = 14 * 24 * 3600;
const key = (slug: string, day: string) => `allotment:health:${slug}:${day}`;

type RedisLike = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: Array<string | number>): Promise<'OK' | null>;
};

interface DayStats {
  success: number;
  failure: number;
  skipped: number;
  totalLatencyMs: number;
  lastErrorCode?: string;
  lastCheckedAt?: string;
}

const empty = (): DayStats => ({ success: 0, failure: 0, skipped: 0, totalLatencyMs: 0 });

export async function recordRegistrarHealth(
  slug: string,
  outcome: HealthOutcome,
  latencyMs: number,
  errorCode?: string,
  now = new Date(),
  redis: RedisLike = getRedisClient() as unknown as RedisLike
): Promise<void> {
  try {
    const k = key(slug, todayIst(now));
    const raw = await redis.get(k);
    const stats: DayStats = raw ? { ...empty(), ...JSON.parse(raw) } : empty();
    stats[outcome] += 1;
    if (outcome !== 'skipped') stats.totalLatencyMs += Math.max(0, Math.round(latencyMs));
    if (outcome === 'failure') stats.lastErrorCode = errorCode;
    stats.lastCheckedAt = now.toISOString();
    await redis.set(k, JSON.stringify(stats), 'EX', TTL_SECONDS);
  } catch {
    // metrics are best effort
  }
}

export interface RegistrarHealthRow {
  slug: string;
  name: string;
  days: number;
  lookups: number;
  success: number;
  failure: number;
  skipped: number;
  successRate: number | null;
  avgLatencyMs: number | null;
  lastErrorCode: string | null;
  lastCheckedAt: string | null;
}

/** Aggregates the last `days` IST days for every registrar in the catalogue. */
export async function getRegistrarHealth(days = 7, now = new Date(), redis: RedisLike = getRedisClient() as unknown as RedisLike): Promise<RegistrarHealthRow[]> {
  const dayKeys = Array.from({ length: days }, (_, i) => todayIst(new Date(now.getTime() - i * 24 * 3600 * 1000)));
  const rows: RegistrarHealthRow[] = [];
  for (const info of Object.values(REGISTRARS)) {
    const total = empty();
    let lastErrorCode: string | null = null;
    let lastCheckedAt: string | null = null;
    for (const day of dayKeys) {
      const raw = await redis.get(key(info.slug, day)).catch(() => null);
      if (!raw) continue;
      const s: DayStats = { ...empty(), ...JSON.parse(raw) };
      total.success += s.success;
      total.failure += s.failure;
      total.skipped += s.skipped;
      total.totalLatencyMs += s.totalLatencyMs;
      if (s.lastCheckedAt && (!lastCheckedAt || s.lastCheckedAt > lastCheckedAt)) {
        lastCheckedAt = s.lastCheckedAt;
        lastErrorCode = s.lastErrorCode ?? lastErrorCode;
      }
    }
    const attempted = total.success + total.failure;
    rows.push({
      slug: info.slug,
      name: info.name,
      days,
      lookups: attempted + total.skipped,
      success: total.success,
      failure: total.failure,
      skipped: total.skipped,
      successRate: attempted ? Math.round((total.success / attempted) * 1000) / 10 : null,
      avgLatencyMs: attempted ? Math.round(total.totalLatencyMs / attempted) : null,
      lastErrorCode,
      lastCheckedAt,
    });
  }
  return rows;
}
