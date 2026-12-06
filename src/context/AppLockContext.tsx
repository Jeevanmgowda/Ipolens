'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { LockScreen } from '@/components/applock/LockScreen';
import {
  MAX_PIN_ATTEMPTS,
  clearActivity,
  clearAppLock,
  createAppLock,
  loadAppLock,
  markActive,
  pinMatches,
  recentlyActive,
  registerBiometric,
  saveAppLock,
  verifyBiometric,
  type AppLockConfig,
} from '@/lib/client/appLock';

interface AppLockContextType {
  /** The lock is set up on this device for the signed-in user. */
  enabled: boolean;
  locked: boolean;
  autoLockSeconds: number;
  biometricEnabled: boolean;
  enable: (pin: string, autoLockSeconds: number) => Promise<void>;
  /** Needs the current PIN. */
  disable: (currentPin: string) => Promise<boolean>;
  changePin: (currentPin: string, nextPin: string) => Promise<boolean>;
  setAutoLock: (seconds: number) => void;
  enableBiometric: () => Promise<void>;
  disableBiometric: () => void;
  lockNow: () => void;
}

const AppLockContext = createContext<AppLockContextType | undefined>(undefined);

export function AppLockProvider({ initialLocked, children }: { initialLocked: boolean; children: React.ReactNode }) {
  const { user, isLoading, signOut } = useAuth();
  const router = useRouter();
  const [config, setConfig] = useState<AppLockConfig | null>(null);
  // Start covered when the server saw the lock cookie, so nothing flashes before the PIN screen.
  const [locked, setLocked] = useState(initialLocked);
  const [resolved, setResolved] = useState(false);
  const hiddenAtRef = useRef<number | null>(null);

  const userId = user?.id;
  const activeConfig = config && userId && config.userId === userId ? config : null;

  // Decide the initial state once we know who is signed in (and again if the account changes).
  useEffect(() => {
    if (isLoading) return;
    const cfg = loadAppLock();
    if (!cfg) clearAppLock(); // stale cookie without a stored lock
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncs from localStorage once the signed-in user is known
    setConfig(cfg);
    const applies = !!(cfg && userId && cfg.userId === userId);
    setLocked(applies ? !recentlyActive(cfg!.autoLockSeconds) : false);
    setResolved(true);
  }, [isLoading, userId]);

  // Lock again after the app has been in the background longer than the auto-lock time.
  useEffect(() => {
    if (!activeConfig) return;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        if (!locked) markActive();
      } else if (hiddenAtRef.current !== null) {
        const away = Date.now() - hiddenAtRef.current;
        hiddenAtRef.current = null;
        if (away >= activeConfig.autoLockSeconds * 1000) setLocked(true);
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
  }, [activeConfig, locked]);

  const persist = useCallback((next: AppLockConfig | null) => {
    if (next) saveAppLock(next);
    else clearAppLock();
    setConfig(next);
  }, []);

  const unlock = useCallback(() => {
    markActive();
    setLocked(false);
  }, []);

  const tryPin = useCallback(
    async (pin: string): Promise<{ ok: boolean; attemptsLeft: number }> => {
      const cfg = loadAppLock();
      if (!cfg) {
        setLocked(false);
        return { ok: true, attemptsLeft: MAX_PIN_ATTEMPTS };
      }
      if (await pinMatches(cfg, pin)) {
        persist({ ...cfg, failedAttempts: 0 });
        unlock();
        return { ok: true, attemptsLeft: MAX_PIN_ATTEMPTS };
      }
      const failedAttempts = cfg.failedAttempts + 1;
      if (failedAttempts >= MAX_PIN_ATTEMPTS) {
        // Too many wrong PINs: forget the lock and the session; a fresh sign-in is required.
        persist(null);
        signOut();
        router.replace('/signin?locked=1');
        return { ok: false, attemptsLeft: 0 };
      }
      persist({ ...cfg, failedAttempts });
      return { ok: false, attemptsLeft: MAX_PIN_ATTEMPTS - failedAttempts };
    },
    [persist, signOut, unlock, router]
  );

  const tryBiometric = useCallback(async (): Promise<boolean> => {
    const cfg = loadAppLock();
    if (!cfg?.biometricId) return false;
    try {
      if (await verifyBiometric(cfg.biometricId)) {
        persist({ ...cfg, failedAttempts: 0 });
        unlock();
        return true;
      }
    } catch {
      // cancelled or not recognised: fall back to the PIN
    }
    return false;
  }, [persist, unlock]);

  const forgotPin = useCallback(() => {
    persist(null);
    signOut();
    router.replace('/signin');
  }, [persist, signOut, router]);

  const value: AppLockContextType = {
    enabled: !!activeConfig,
    locked: locked && !!activeConfig,
    autoLockSeconds: activeConfig?.autoLockSeconds ?? 60,
    biometricEnabled: !!activeConfig?.biometricId,
    enable: async (pin, autoLockSeconds) => {
      if (!user) throw new Error('Sign in to set up app lock.');
      persist(await createAppLock(user.id, pin, autoLockSeconds));
      markActive();
    },
    disable: async (currentPin) => {
      if (!activeConfig || !(await pinMatches(activeConfig, currentPin))) return false;
      persist(null);
      return true;
    },
    changePin: async (currentPin, nextPin) => {
      if (!activeConfig || !(await pinMatches(activeConfig, currentPin))) return false;
      const fresh = await createAppLock(activeConfig.userId, nextPin, activeConfig.autoLockSeconds);
      persist({ ...fresh, biometricId: activeConfig.biometricId });
      return true;
    },
    setAutoLock: (seconds) => {
      if (activeConfig) persist({ ...activeConfig, autoLockSeconds: seconds });
    },
    enableBiometric: async () => {
      if (!activeConfig || !user) return;
      const biometricId = await registerBiometric(user.id, user.name);
      persist({ ...activeConfig, biometricId });
    },
    disableBiometric: () => {
      if (activeConfig) persist({ ...activeConfig, biometricId: undefined });
    },
    lockNow: () => {
      if (!activeConfig) return;
      clearActivity();
      setLocked(true);
    },
  };

  // Covered while we do not yet know whether the lock applies (only when the lock cookie was present).
  const showSplash = initialLocked && !resolved;
  const showLock = resolved && locked && !!activeConfig;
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
          pinLength={activeConfig?.pinLength ?? 4}
          biometric={!!activeConfig?.biometricId}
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
