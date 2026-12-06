'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { LockScreen } from '@/components/applock/LockScreen';
import {
  DEFAULT_AUTO_LOCK_SECONDS,
  MAX_PIN_ATTEMPTS,
  clearActivity,
  dropLegacyDeviceLock,
  loadBiometricId,
  markActive,
  recentlyActive,
  registerBiometric,
  saveBiometricId,
  setLockCookie,
  verifyBiometric,
} from '@/lib/client/appLock';

/** The account's lock, as GET /api/user/app-lock reports it. */
interface LockStatus {
  enabled: boolean;
  pinLength: number;
  autoLockSeconds: number;
  /** Signed in with a password or Google in the last few minutes: the PIN can be reset without the old one. */
  canResetWithoutPin: boolean;
}

export type LockActionResult = { ok: true } | { ok: false; error: string };

interface AppLockContextType {
  /** The signed-in account has an app lock (it applies on every device). */
  enabled: boolean;
  /** The account's lock status has been loaded. */
  ready: boolean;
  locked: boolean;
  autoLockSeconds: number;
  canResetWithoutPin: boolean;
  /** Fingerprint / Face ID unlock is set up on this device. */
  biometricEnabled: boolean;
  enable: (pin: string, autoLockSeconds: number) => Promise<LockActionResult>;
  /** Needs the current PIN, unless canResetWithoutPin. */
  changePin: (currentPin: string, nextPin: string) => Promise<LockActionResult>;
  disable: (currentPin: string) => Promise<LockActionResult>;
  setAutoLock: (seconds: number) => Promise<LockActionResult>;
  enableBiometric: () => Promise<void>;
  disableBiometric: () => void;
  lockNow: () => void;
}

const AppLockContext = createContext<AppLockContextType | undefined>(undefined);

const API = '/api/user/app-lock';
const NETWORK_ERROR = 'Could not reach IPOLENS. Check your connection and try again.';

/** Last known status per account, so the lock still shows the right keypad when offline. */
const STATUS_CACHE_KEY = 'ipolens_applock_status_v1';

function readCachedStatus(userId: string): LockStatus | null {
  try {
    const raw = localStorage.getItem(STATUS_CACHE_KEY);
    const rec = raw ? (JSON.parse(raw) as LockStatus & { userId?: string }) : null;
    return rec?.userId === userId ? { ...rec, canResetWithoutPin: false } : null;
  } catch {
    return null;
  }
}

function writeCachedStatus(userId: string, status: LockStatus | null): void {
  try {
    if (status?.enabled) localStorage.setItem(STATUS_CACHE_KEY, JSON.stringify({ ...status, userId }));
    else localStorage.removeItem(STATUS_CACHE_KEY);
  } catch {
    // storage unavailable
  }
}

async function callApi(method: string, path: string, body?: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

function toStatus(data: Record<string, unknown> | undefined, prev?: LockStatus | null): LockStatus {
  const enabled = data?.enabled === true;
  return {
    enabled,
    pinLength: typeof data?.pinLength === 'number' ? data.pinLength : prev?.pinLength ?? 4,
    autoLockSeconds: typeof data?.autoLockSeconds === 'number' ? data.autoLockSeconds : prev?.autoLockSeconds ?? DEFAULT_AUTO_LOCK_SECONDS,
    canResetWithoutPin: enabled && data?.canResetWithoutPin === true,
  };
}

export function AppLockProvider({ initialLocked, children }: { initialLocked: boolean; children: React.ReactNode }) {
  const { user, isLoading, signOut } = useAuth();
  const router = useRouter();
  const [status, setStatus] = useState<LockStatus | null>(null);
  const [statusUserId, setStatusUserId] = useState<string | null>(null);
  // Start covered when the server saw the lock cookie, so nothing flashes before the PIN screen.
  const [locked, setLocked] = useState(initialLocked);
  const [resolved, setResolved] = useState(false);
  const [biometricId, setBiometricId] = useState<string | null>(null);
  const hiddenAtRef = useRef<number | null>(null);
  /** undefined until auth has loaded once; then the last seen user id (null when signed out). */
  const lastUserRef = useRef<string | null | undefined>(undefined);

  const userId = user?.id ?? null;
  const activeStatus = status && userId && statusUserId === userId && status.enabled ? status : null;

  const applyStatus = useCallback((uid: string, next: LockStatus) => {
    setStatus(next);
    setStatusUserId(uid);
    writeCachedStatus(uid, next);
    setLockCookie(next.enabled);
  }, []);

  // Load the account's lock once we know who is signed in (and again if the account changes).
  useEffect(() => {
    if (isLoading) return;
    dropLegacyDeviceLock();
    const previous = lastUserRef.current;
    lastUserRef.current = userId;
    if (!userId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- signed out: nothing to lock
      setStatus(null);
      setStatusUserId(null);
      setLocked(false);
      setResolved(true);
      setLockCookie(false);
      return;
    }
    // Signed in just now in this tab (password or Google): that proves who it is, so start unlocked.
    const justSignedIn = previous === null;
    if (justSignedIn) markActive();
    setBiometricId(loadBiometricId(userId));

    let cancelled = false;
    void (async () => {
      let next: LockStatus | null;
      try {
        const res = await callApi('GET', API);
        if (res.status === 401) return; // session ended; AuthContext handles sign-out
        next = res.status === 200 ? toStatus(res.data.data as Record<string, unknown>) : readCachedStatus(userId);
      } catch {
        next = readCachedStatus(userId); // offline: fall back to what this device last knew
      }
      if (cancelled) return;
      if (next) applyStatus(userId, next);
      else if (initialLocked) setLockCookie(false);
      setLocked(!!next?.enabled && !justSignedIn && !recentlyActive(next.autoLockSeconds));
      setResolved(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [isLoading, userId, applyStatus, initialLocked]);

  // Lock again after the app has been in the background longer than the auto-lock time.
  useEffect(() => {
    if (!activeStatus) return;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        if (!locked) markActive();
      } else if (hiddenAtRef.current !== null) {
        const away = Date.now() - hiddenAtRef.current;
        hiddenAtRef.current = null;
        if (away >= activeStatus.autoLockSeconds * 1000) setLocked(true);
      }
    };
    const onPageHide = () => {
      if (!locked) markActive();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    // Keep the activity stamp fresh while the app is open, so a reload does not ask for the PIN.
    const timer = window.setInterval(() => {
      if (!locked && document.visibilityState === 'visible') markActive();
    }, 15_000);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.clearInterval(timer);
    };
  }, [activeStatus, locked]);

  const unlock = useCallback(() => {
    markActive();
    setLocked(false);
  }, []);

  /** The server signed this device out after too many wrong PINs. */
  const signedOutByLock = useCallback(() => {
    signOut();
    router.replace('/signin?locked=1');
  }, [signOut, router]);

  const tryPin = useCallback(
    async (pin: string): Promise<{ ok: boolean; attemptsLeft: number; error?: string }> => {
      try {
        const res = await callApi('POST', `${API}/verify`, { pin });
        if (res.status === 200) {
          unlock();
          return { ok: true, attemptsLeft: MAX_PIN_ATTEMPTS };
        }
        if (res.status === 401) {
          signedOutByLock();
          return { ok: false, attemptsLeft: 0 };
        }
        if (res.status === 403 && typeof res.data.attemptsLeft === 'number') {
          return { ok: false, attemptsLeft: res.data.attemptsLeft };
        }
        return { ok: false, attemptsLeft: -1, error: typeof res.data.error === 'string' ? res.data.error : NETWORK_ERROR };
      } catch {
        return { ok: false, attemptsLeft: -1, error: NETWORK_ERROR };
      }
    },
    [unlock, signedOutByLock]
  );

  const tryBiometric = useCallback(async (): Promise<boolean> => {
    if (!biometricId) return false;
    try {
      if (await verifyBiometric(biometricId)) {
        unlock();
        return true;
      }
    } catch {
      // cancelled or not recognised: fall back to the PIN
    }
    return false;
  }, [biometricId, unlock]);

  const forgotPin = useCallback(() => {
    signOut();
    router.replace('/signin?resetpin=1');
  }, [signOut, router]);

  /** Runs a change against the API and applies the new status; handles wrong PIN and sign-out. */
  const mutate = useCallback(
    async (method: string, body: unknown): Promise<LockActionResult> => {
      if (!userId) return { ok: false, error: 'Sign in to use app lock.' };
      try {
        const res = await callApi(method, API, body);
        if (res.status === 200) {
          applyStatus(userId, toStatus(res.data.data as Record<string, unknown>, status));
          return { ok: true };
        }
        if (res.status === 401 && res.data.signedOut) {
          signedOutByLock();
          return { ok: false, error: String(res.data.error) };
        }
        // The fresh-sign-in window has passed: ask for the current PIN from now on.
        if (res.status === 403 && status?.canResetWithoutPin) applyStatus(userId, { ...status, canResetWithoutPin: false });
        const error = typeof res.data.error === 'string' ? res.data.error : 'Something went wrong. Try again.';
        const left = typeof res.data.attemptsLeft === 'number' ? ` ${res.data.attemptsLeft} attempt${res.data.attemptsLeft === 1 ? '' : 's'} left.` : '';
        return { ok: false, error: error + left };
      } catch {
        return { ok: false, error: NETWORK_ERROR };
      }
    },
    [userId, status, applyStatus, signedOutByLock]
  );

  const value: AppLockContextType = {
    enabled: !!activeStatus,
    ready: resolved && (!userId || statusUserId === userId),
    locked: locked && !!activeStatus,
    autoLockSeconds: activeStatus?.autoLockSeconds ?? DEFAULT_AUTO_LOCK_SECONDS,
    canResetWithoutPin: !!activeStatus?.canResetWithoutPin,
    biometricEnabled: !!biometricId,
    enable: async (pin, autoLockSeconds) => {
      const result = await mutate('PUT', { pin, autoLockSeconds });
      if (result.ok) markActive();
      return result;
    },
    changePin: (currentPin, nextPin) => mutate('PUT', { pin: nextPin, currentPin }),
    disable: async (currentPin) => {
      const result = await mutate('DELETE', { pin: currentPin });
      if (result.ok && userId) {
        saveBiometricId(userId, null);
        setBiometricId(null);
      }
      return result;
    },
    setAutoLock: (seconds) => mutate('PATCH', { autoLockSeconds: seconds }),
    enableBiometric: async () => {
      if (!activeStatus || !user) return;
      const id = await registerBiometric(user.id, user.name);
      saveBiometricId(user.id, id);
      setBiometricId(id);
    },
    disableBiometric: () => {
      if (userId) saveBiometricId(userId, null);
      setBiometricId(null);
    },
    lockNow: () => {
      if (!activeStatus) return;
      clearActivity();
      setLocked(true);
    },
  };

  // Covered while we do not yet know whether the lock applies (only when the lock cookie was present).
  const showSplash = initialLocked && !resolved;
  const showLock = resolved && locked && !!activeStatus;
  const covered = showSplash || showLock;

  return (
    <AppLockContext.Provider value={value}>
      <div className="flex flex-1 flex-col" inert={covered} aria-hidden={covered || undefined}>
        {children}
      </div>
      {covered && (
        <LockScreen
          loading={showSplash}
          userName={user?.name}
          pinLength={activeStatus?.pinLength ?? 4}
          biometric={!!biometricId}
          onPin={tryPin}
          onBiometric={tryBiometric}
          onForgot={forgotPin}
        />
      )}
    </AppLockContext.Provider>
  );
}

export function useAppLock(): AppLockContextType {
  const ctx = useContext(AppLockContext);
  if (!ctx) throw new Error('useAppLock must be used within an AppLockProvider');
  return ctx;
}
