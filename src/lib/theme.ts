/**
 * Appearance preferences (colour mode and accent palette).
 *
 * The choice is stored in a cookie so the root layout can render the right
 * `data-mode` / `data-accent` attributes on <html> on the server: no inline
 * script and no flash of the default theme on load. The palettes themselves
 * live in globals.css as overrides of Tailwind's colour variables.
 */

export const THEME_MODES = ['dark', 'light'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export const ACCENTS = ['ochre', 'sage', 'ink', 'clay'] as const;
export type Accent = (typeof ACCENTS)[number];

export const DEFAULT_MODE: ThemeMode = 'dark';
export const DEFAULT_ACCENT: Accent = 'ochre';

export const MODE_COOKIE = 'ipolens-mode';
export const ACCENT_COOKIE = 'ipolens-accent';

/** Swatch colours for the settings page (the accent's 500 step). */
export const ACCENT_SWATCHES: Record<Accent, { label: string; color: string }> = {
  ochre: { label: 'Ochre', color: 'oklch(67% 0.105 78)' },
  sage: { label: 'Sage', color: 'oklch(67% 0.070 150)' },
  ink: { label: 'Ink', color: 'oklch(67% 0.070 255)' },
  clay: { label: 'Clay', color: 'oklch(67% 0.100 38)' },
};

/** Browser UI colour (address bar on mobile) for each mode. */
export const MODE_THEME_COLOR: Record<ThemeMode, string> = {
  dark: '#151411',
  light: '#f6f4ef',
};

export function parseMode(value: string | undefined | null): ThemeMode {
  return (THEME_MODES as readonly string[]).includes(value ?? '') ? (value as ThemeMode) : DEFAULT_MODE;
}

export function parseAccent(value: string | undefined | null): Accent {
  return (ACCENTS as readonly string[]).includes(value ?? '') ? (value as Accent) : DEFAULT_ACCENT;
}

const ONE_YEAR = 60 * 60 * 24 * 365;

/** Apply a preference immediately and persist it for the next server render. */
export function applyThemePreference(mode: ThemeMode, accent: Accent): void {
  const root = document.documentElement;
  root.dataset.mode = mode;
  root.dataset.accent = accent;
  root.style.colorScheme = mode;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', MODE_THEME_COLOR[mode]);
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${MODE_COOKIE}=${mode}; Path=/; Max-Age=${ONE_YEAR}; SameSite=Lax${secure}`;
  document.cookie = `${ACCENT_COOKIE}=${accent}; Path=/; Max-Age=${ONE_YEAR}; SameSite=Lax${secure}`;
}
