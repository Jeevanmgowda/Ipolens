/** Browser helpers for turning on Web Push alerts. */

export function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function isBrave(): boolean {
  return typeof navigator !== 'undefined' && 'brave' in navigator;
}

/**
 * Turns a failed push sign-up into a message the user can act on. The browser's own text
 * (for example "Registration failed - push service error") does not say what to do.
 */
export function pushErrorMessage(err: unknown): string {
  const name = (err as { name?: string } | null)?.name ?? '';
  const message = (err as { message?: string } | null)?.message ?? '';
  if (name === 'NotAllowedError' || /permission|denied|blocked/i.test(message)) {
    return 'Notifications are blocked for this site. Allow them in your browser\u2019s site settings, then try again.';
  }
  if (name === 'AbortError' || /push service|registration failed/i.test(message)) {
    return isBrave()
      ? 'Brave blocked push sign-up. Turn on \u201cUse Google services for push messaging\u201d in brave://settings/privacy, restart Brave, then try again.'
      : 'Your browser\u2019s push service refused the sign-up. Check that this browser can reach its push service (a VPN, firewall or privacy setting can block it), then try again.';
  }
  return message || 'Could not turn on push alerts.';
}
