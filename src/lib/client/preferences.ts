/**
 * Device preferences set on the Settings page. Stored in cookies on this browser (no account
 * needed) so the server can render the saved state on first paint.
 */

export const MOTION_COOKIE = 'ipolens-motion';
export const AUTO_REFRESH_COOKIE = 'ipolens-auto-refresh';
const ONE_YEAR = 60 * 60 * 24 * 365;

function writeCookie(name: string, value: string | null): void {
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie =
    value === null
      ? `${name}=; Path=/; Max-Age=0; SameSite=Lax${secure}`
      : `${name}=${value}; Path=/; Max-Age=${ONE_YEAR}; SameSite=Lax${secure}`;
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const hit = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
  return hit ? hit.slice(name.length + 1) : null;
}

/** Live dashboards refresh every minute unless this is switched off. */
export function autoRefreshEnabled(): boolean {
  return readCookie(AUTO_REFRESH_COOKIE) !== 'off';
}

export function setAutoRefresh(on: boolean): void {
  writeCookie(AUTO_REFRESH_COOKIE, on ? null : 'off');
}

export function setReduceMotion(on: boolean): void {
  const root = document.documentElement;
  if (on) root.dataset.motion = 'reduce';
  else delete root.dataset.motion;
  writeCookie(MOTION_COOKIE, on ? 'reduce' : null);
}
