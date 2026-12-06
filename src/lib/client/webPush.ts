/** Browser helpers for turning on Web Push alerts (desktop & mobile PWA). */

export function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function isBrave(): boolean {
  return typeof navigator !== 'undefined' && 'brave' in navigator;
}

export function isPushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1);
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const navStandalone = (navigator as { standalone?: boolean }).standalone === true;
  const displayStandalone = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
  return navStandalone || displayStandalone;
}

async function lookupPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/sw.js');
  return reg ? await reg.pushManager.getSubscription() : null;
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  try {
    return await lookupPushSubscription();
  } catch {
    return null;
  }
}

export async function enablePushNotifications(prefetchedPublicKey?: string | null): Promise<PushSubscription> {
  if (!isPushSupported()) {
    throw new Error(
      isIosDevice() && !isStandalonePwa()
        ? 'On iPhone or iPad, tap Share → Add to Home Screen, then open IPOLENS from your Home Screen to enable mobile notifications.'
        : 'Push notifications are not supported in this browser.'
    );
  }
  // Request permission synchronously inside the click handler before any network/async work.
  const permissionPromise = Notification.requestPermission();
  if ((await permissionPromise) !== 'granted') {
    throw new Error('Notifications are blocked in this browser.');
  }
  let publicKey = prefetchedPublicKey || '';
  if (!publicKey) {
    const cfg = await (await fetch('/api/push/subscribe')).json();
    if (!cfg?.configured || typeof cfg.publicKey !== 'string' || !cfg.publicKey) {
      throw new Error('Push is not set up on this server.');
    }
    publicKey = cfg.publicKey;
  }
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ||
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
    }));
  const res = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(sub.toJSON()),
  });
  if (!res.ok) throw new Error('Could not register this browser.');
  return sub;
}

export async function disablePushNotifications(): Promise<void> {
  const sub = await lookupPushSubscription();
  if (!sub) return;
  await fetch('/api/push/subscribe', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: sub.endpoint }),
  });
  await sub.unsubscribe();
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
