/**
 * App lock: a PIN (and optionally the device's fingerprint / Face ID) that hides IPOLENS when it
 * is opened or comes back after a while, like a banking app.
 *
 * The PIN belongs to the account (see /api/user/app-lock), so it is the same on every device the
 * user signs in on, and it is only ever checked by the server. Fingerprint / Face ID is a
 * WebAuthn credential that cannot leave the device, so it is turned on per device.
 */

export {
  AUTO_LOCK_OPTIONS,
  DEFAULT_AUTO_LOCK_SECONDS,
  MAX_PIN_ATTEMPTS,
  PIN_MAX_LENGTH,
  PIN_MIN_LENGTH,
  isValidPin,
  isWeakPin,
  newPinProblem,
} from '@/lib/appLockRules';

export const APP_LOCK_COOKIE = 'ipolens_applock';
/** Per-device fingerprint / Face ID credential for one account. */
const BIOMETRIC_KEY = 'ipolens_applock_bio_v1';
/** Device-only lock from before the PIN moved to the account; removed on sight. */
const LEGACY_STORAGE_KEY = 'ipolens_applock_v1';
/** Per-tab record of the last moment the app was unlocked and in use. */
const ACTIVITY_KEY = 'ipolens_applock_active';

const toB64 = (bytes: ArrayBuffer | Uint8Array) => {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s);
};
const fromB64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const toB64Url = (bytes: ArrayBuffer | Uint8Array) => toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64Url = (s: string) => fromB64(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));

function safeStorage(kind: 'local' | 'session'): Storage | null {
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

/** Remembers that this browser should cover the page on first paint until the lock is checked. */
export function setLockCookie(on: boolean): void {
  try {
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = on
      ? `${APP_LOCK_COOKIE}=1; Path=/; Max-Age=31536000; SameSite=Lax${secure}`
      : `${APP_LOCK_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  } catch {
    // cookies unavailable
  }
}

/** Forgets this device's lock state (sign-out). The account's PIN stays on the server. */
export function clearAppLock(): void {
  try {
    safeStorage('local')?.removeItem(LEGACY_STORAGE_KEY);
    safeStorage('local')?.removeItem(BIOMETRIC_KEY);
    safeStorage('session')?.removeItem(ACTIVITY_KEY);
  } catch {
    // storage unavailable
  }
  setLockCookie(false);
}

export function dropLegacyDeviceLock(): void {
  try {
    safeStorage('local')?.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // storage unavailable
  }
}

/** This device's fingerprint / Face ID credential for the given account, if set up. */
export function loadBiometricId(userId: string): string | null {
  try {
    const raw = safeStorage('local')?.getItem(BIOMETRIC_KEY);
    const rec = raw ? (JSON.parse(raw) as { userId?: string; credentialId?: string }) : null;
    return rec?.userId === userId && rec.credentialId ? rec.credentialId : null;
  } catch {
    return null;
  }
}

export function saveBiometricId(userId: string, credentialId: string | null): void {
  const store = safeStorage('local');
  if (!store) return;
  if (credentialId) store.setItem(BIOMETRIC_KEY, JSON.stringify({ userId, credentialId }));
  else store.removeItem(BIOMETRIC_KEY);
}

// --- Activity: decides whether a reload or a return from the background needs the PIN ---

export function markActive(now = Date.now()): void {
  safeStorage('session')?.setItem(ACTIVITY_KEY, String(now));
}

export function clearActivity(): void {
  safeStorage('session')?.removeItem(ACTIVITY_KEY);
}

/** True when this tab was unlocked and used within the auto-lock window. */
export function recentlyActive(autoLockSeconds: number, now = Date.now()): boolean {
  const raw = safeStorage('session')?.getItem(ACTIVITY_KEY);
  const at = raw ? Number(raw) : NaN;
  if (!Number.isFinite(at)) return false;
  // "Immediately" still survives a reload of the open tab (a couple of seconds).
  const windowMs = Math.max(autoLockSeconds * 1000, 3000);
  return now - at >= 0 && now - at < windowMs;
}

// --- Fingerprint / Face ID (WebAuthn platform authenticator, user verification required) ---

export async function isBiometricAvailable(): Promise<boolean> {
  try {
    return (
      typeof window !== 'undefined' &&
      window.isSecureContext &&
      typeof PublicKeyCredential !== 'undefined' &&
      (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())
    );
  } catch {
    return false;
  }
}

export async function registerBiometric(userId: string, displayName: string): Promise<string> {
  const userHandle = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ipolens-applock:${userId}`)));
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'IPOLENS', id: location.hostname },
      user: { id: userHandle, name: `${displayName} (app lock)`, displayName: `${displayName} — IPOLENS app lock` },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      timeout: 60_000,
      attestation: 'none',
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('No credential was created.');
  return toB64Url(cred.rawId);
}

/** Resolves true only when the device confirmed the user (fingerprint, face or device PIN). */
export async function verifyBiometric(credentialId: string): Promise<boolean> {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id: fromB64Url(credentialId), transports: ['internal'] }],
      userVerification: 'required',
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  const data = (cred?.response as AuthenticatorAssertionResponse | undefined)?.authenticatorData;
  if (!data) return false;
  const flags = new Uint8Array(data)[32] ?? 0;
  return (flags & 0x04) !== 0; // UV: user verified
}
