import { z } from 'zod';
import { parseFeatureFlags } from '@/lib/featureFlags';
import { parseDsn } from '@/lib/monitoring/errorTracker';

/**
 * Environment check, run at server start (src/instrumentation.ts) and before deployments
 * (npm run env:check). Reports variable names and what is wrong, never values.
 */

type Env = Record<string, string | undefined>;

export interface EnvReport {
  /** Problems that break sign-in, stored data or scheduled jobs. */
  errors: string[];
  /** Features that stay off or run degraded. */
  warnings: string[];
}

const PLACEHOLDER = /your[_-]|changeme|replace[_-]?me|_here$|example\.com/i;
const integer = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

/** Format of variables that are set; whether one must be set depends on the environment. */
const FORMATS: Record<string, z.ZodType> = {
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\/\S+$/, 'must start with postgres:// or postgresql://'),
  REDIS_URL: z.string().regex(/^rediss?:\/\//, 'must start with redis:// or rediss://'),
  NEXT_PUBLIC_SITE_URL: z.url('must be an absolute URL'),
  CLIENT_URL: z.url('must be an absolute URL'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']),
  APP_ENV: z.enum(['development', 'test', 'staging', 'production']),
  TRUSTED_PROXY_HOPS: integer(1, 10),
  ALLOTMENT_SCAN_BUDGET: integer(0, 100_000),
  VAPID_SUBJECT: z.string().regex(/^(mailto:|https:\/\/)/, 'must start with mailto: or https://'),
  SENTRY_DSN: z.string().refine((v) => parseDsn(v) !== null, 'is not a valid DSN'),
};

export function checkEnv(env: Env = process.env): EnvReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const get = (name: string) => env[name]?.trim() || undefined;

  for (const [name, format] of Object.entries(FORMATS)) {
    const value = get(name);
    const result = value === undefined ? null : format.safeParse(value);
    if (result && !result.success) errors.push(`${name} ${result.error.issues[0].message}`);
  }
  for (const problem of parseFeatureFlags(env.FEATURE_FLAGS).problems) errors.push(`FEATURE_FLAGS: ${problem}`);

  if (env.NODE_ENV === 'production') {
    const deployed = get('APP_ENV') ?? get('VERCEL_ENV');
    if (!get('DATABASE_URL') && !get('POSTGRES_URL')) errors.push('DATABASE_URL is required: accounts and IPO data are stored there');
    for (const name of ['PAN_ENCRYPTION_KEY', 'CRON_SECRET']) {
      const value = get(name);
      if (!value) {
        // Older deployments encrypt with NEXTAUTH_SECRET; adding a different key would make stored PANs unreadable.
        if (name === 'PAN_ENCRYPTION_KEY' && get('NEXTAUTH_SECRET')) {
          warnings.push('PAN_ENCRYPTION_KEY is not set: NEXTAUTH_SECRET is used instead. Set it to that same value before ever changing NEXTAUTH_SECRET');
        } else {
          errors.push(`${name} is required`);
        }
      } else if (PLACEHOLDER.test(value)) {
        errors.push(`${name} still has a placeholder value`);
      } else if (value.length < 32) {
        warnings.push(`${name} is shorter than 32 characters`);
      }
    }
    if (!get('NEXT_PUBLIC_SITE_URL')) warnings.push('NEXT_PUBLIC_SITE_URL is not set: canonical links and the sitemap point at localhost');
    if (!get('UPSTASH_REDIS_URL') && !get('REDIS_URL')) warnings.push('No Redis URL: rate limits are counted per instance');
    if (!get('SENTRY_DSN')) warnings.push('SENTRY_DSN is not set: errors are only in the logs');
    if (deployed === 'production' && get('USE_MOCK_MARKET_DATA') === 'true') warnings.push('USE_MOCK_MARKET_DATA is ignored in production');
  }

  const pairs = [
    ['NEXT_PUBLIC_VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY'],
    ['UPSTOX_CLIENT_ID', 'UPSTOX_CLIENT_SECRET'],
  ];
  for (const [a, b] of pairs) {
    if (Boolean(get(a)) !== Boolean(get(b))) warnings.push(`${a} and ${b} must be set together`);
  }
  return { errors, warnings };
}
