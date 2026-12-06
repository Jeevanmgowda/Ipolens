/**
 * App lock: a PIN (and optionally the device's fingerprint / Face ID) that hides IPOLENS on this
 * device when it is opened or comes back after a while, like a banking app.
 *
 * It is a per-device privacy screen on top of the server session, not a replacement for it:
 * the PIN never leaves the device (only a PBKDF2 hash is kept in localStorage), and too many
 * wrong PINs sign the device out, so a new SMS code or password is needed.
 */

export const APP_LOCK_COOKIE = 'ipolens_applock';
const STORAGE_KEY = 'ipolens_applock_v1';
/** Per-tab record of the last moment the app was unlocked and in use. */
const ACTIVITY_KEY = 'ipolens_applock_active';

export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 6;
export const MAX_PIN_ATTEMPTS = 5;
const PBKDF2_ITERATIONS = 210_000;

export const AUTO_LOCK_OPTIONS: ReadonlyArray<{ seconds: number; label: string }> = [
  { seconds: 0, label: 'Immediately' },
  { seconds: 60, label: 'After 1 minute' },
  { seconds: 5 * 60, label: 'After 5 minutes' },
  { seconds: 15 * 60, label: 'After 15 minutes' },
  { seconds: 60 * 60, label: 'After 1 hour' },
];
export const DEFAULT_AUTO_LOCK_SECONDS = 60;

export interface AppLockConfig {
  v: 1;
  userId: string;
  salt: string;
  hash: string;
  iterations: number;
  pinLength: number;
  /** Lock after the app has been in the background this long. */
  autoLockSeconds: number;
  /** WebAuthn credential id (base64url) for fingerprint / Face ID unlock. */
  biometricId?: string;
  failedAttempts: number;
}

const toB64 = (bytes: ArrayBuffer | Uint8Array) => {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s);
};
const fromB64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const toB64Url = (bytes: ArrayBuffer | Uint8Array) => toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64Url = (s: string) => fromB64(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));

export function isValidPin(pin: string): boolean {
  return new RegExp(`^\\d{${PIN_MIN_LENGTH},${PIN_MAX_LENGTH}}$`).test(pin);
}

/** PINs that are too easy to guess (repeated or sequential digits). */
export function isWeakPin(pin: string): boolean {
  if (/^(\d)\1+$/.test(pin)) return true;
  const asc = '01234567890123456789';
  const desc = '98765432109876543210';
  return asc.includes(pin) || desc.includes(pin);
}

function safeStorage(kind: 'local' | 'session'): Storage | null {
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

function setLockCookie(on: boolean): void {
  try {
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = on
      ? `${APP_LOCK_COOKIE}=1; Path=/; Max-Age=31536000; SameSite=Lax${secure}`
      : `${APP_LOCK_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  } catch {
    // cookies unavailable
  }
}

export function loadAppLock(): AppLockConfig | null {
  try {
    const raw = safeStorage('local')?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const cfg = JSON.parse(raw) as AppLockConfig;
    if (cfg?.v !== 1 || !cfg.userId || !cfg.hash || !cfg.salt) return null;
    return cfg;
  } catch {
    return null;
  }
}

export function saveAppLock(cfg: AppLockConfig): void {
  safeStorage('local')?.setItem(STORAGE_KEY, JSON.stringify(cfg));
  setLockCookie(true);
}

/** Turns the lock off on this device (also used on sign-out). */
export function clearAppLock(): void {
  try {
    safeStorage('local')?.removeItem(STORAGE_KEY);
    safeStorage('session')?.removeItem(ACTIVITY_KEY);
  } catch {
    // storage unavailable
  }
  setLockCookie(false);
}

async function derive(pin: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    key,
    256
  );
  return toB64(bits);
}

export async function createAppLock(userId: string, pin: string, autoLockSeconds = DEFAULT_AUTO_LOCK_SECONDS): Promise<AppLockConfig> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return {
    v: 1,
    userId,
    salt: toB64(salt),
    hash: await derive(pin, salt, PBKDF2_ITERATIONS),
    iterations: PBKDF2_ITERATIONS,
    pinLength: pin.length,
    autoLockSeconds,
    failedAttempts: 0,
  };
}

export async function pinMatches(cfg: AppLockConfig, pin: string): Promise<boolean> {
  if (!isValidPin(pin)) return false;
  const candidate = await derive(pin, fromB64(cfg.salt), cfg.iterations);
  // Constant-time comparison of the two hashes.
  if (candidate.length !== cfg.hash.length) return false;
  let diff = 0;
  for (let i = 0; i < candidate.length; i++) diff |= candidate.charCodeAt(i) ^ cfg.hash.charCodeAt(i);
  return diff === 0;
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
