import { createHash } from 'crypto';

/**
 * Feature flags for controlled releases and quick shut-offs, set with the FEATURE_FLAGS variable:
 *
 *   FEATURE_FLAGS="two_factor_setup=25%,ai_analysis=off"
 *
 * on | off | N% (a stable share of users). Flags not listed use the default below; unknown names
 * and values are ignored here and reported by the environment check. On Vercel, a changed variable
 * takes effect on the next deployment (redeploying the current build is enough).
 */
export const FLAG_DEFAULTS = {
  /** Lets users turn on two-factor sign-in. Accounts that already use it are always asked for a code. */
  two_factor_setup: true,
  /** Calls to paid AI providers: DRHP analysis, Q&A and AI predictions. */
  ai_analysis: true,
} as const;

export type FeatureFlag = keyof typeof FLAG_DEFAULTS;

/** Percentage of users a value enables, or null when it is not a valid value. */
function percentage(value: string): number | null {
  if (value === 'on') return 100;
  if (value === 'off') return 0;
  const match = /^(\d{1,3})%$/.exec(value);
  return match && Number(match[1]) <= 100 ? Number(match[1]) : null;
}

export function parseFeatureFlags(raw: string | undefined): { flags: Partial<Record<FeatureFlag, number>>; problems: string[] } {
  const flags: Partial<Record<FeatureFlag, number>> = {};
  const problems: string[] = [];
  for (const entry of (raw ?? '').split(',').map((e) => e.trim()).filter(Boolean)) {
    const [name, value = ''] = entry.split('=').map((p) => p.trim().toLowerCase());
    const share = percentage(value);
    if (!Object.hasOwn(FLAG_DEFAULTS, name)) problems.push(`unknown flag "${name}"`);
    else if (share === null) problems.push(`"${name}" must be on, off or a percentage such as 25%`);
    else flags[name as FeatureFlag] = share;
  }
  return { flags, problems };
}

/** Partial roll-outs need the user id; without one only a 100% flag is on. */
export function isFeatureEnabled(flag: FeatureFlag, userId?: string, raw = process.env.FEATURE_FLAGS): boolean {
  const share = parseFeatureFlags(raw).flags[flag] ?? (FLAG_DEFAULTS[flag] ? 100 : 0);
  if (share === 100 || share === 0 || !userId) return share === 100;
  // The flag name is part of the hash so different flags reach different users first.
  return createHash('sha256').update(`${flag}:${userId}`).digest().readUInt32BE(0) % 100 < share;
}
