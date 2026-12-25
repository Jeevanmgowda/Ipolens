'use client';

import React, { createContext, useContext, useState, useEffect } from 'react';
import { User, SignInCredentials, SignUpCredentials, GoogleAuthPayload } from '@/types/auth';
import { clearAppLock } from '@/lib/client/appLock';

interface AuthResult {
  success: boolean;
  error?: string;
  /** The password or Google step passed; the account also needs a two-factor code. */
  twoFactorRequired?: boolean;
  /** The two-factor step has expired: start the sign-in again. */
  restart?: boolean;
}

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  signIn: (creds: SignInCredentials) => Promise<AuthResult>;
  verifyTwoFactor: (code: string) => Promise<AuthResult>;
  signUp: (creds: SignUpCredentials) => Promise<AuthResult>;
  signInWithGoogle: (payload: GoogleAuthPayload) => Promise<AuthResult>;
  signUpWithGoogle: (payload: GoogleAuthPayload) => Promise<AuthResult>;
  signOut: () => void;
}

const LEGACY_STORAGE_KEY = 'ipolens_user_session';

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  // Hydrate strictly from the server session (HttpOnly cookie) on client mount.
  useEffect(() => {
    let cancelled = false;
    try {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      // storage unavailable
    }
    fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.success && data.user) setUser(data.user);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const saveUserSession = (userProfile: User) => {
    setUser(userProfile);
  };

  const signIn = async (creds: SignInCredentials): Promise<AuthResult> => {
    try {
      const res = await fetch('/api/auth/signin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(creds),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || 'Authentication failed' };
      }
      if (data.twoFactorRequired) return { success: false, twoFactorRequired: true };

      saveUserSession(data.user);
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : 'Network error during sign in' };
    }
  };

  const verifyTwoFactor = async (code: string): Promise<AuthResult> => {
    try {
      const res = await fetch('/api/auth/two-factor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) return { success: false, error: data.error, restart: data.restart };
      saveUserSession(data.user);
      return { success: true };
    } catch {
      return { success: false, error: 'Could not reach the server. Try again.' };
    }
  };

  const signUp = async (creds: SignUpCredentials): Promise<AuthResult> => {
    try {
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(creds),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || 'Registration failed' };
      }

      saveUserSession(data.user);
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : 'Network error during sign up' };
    }
  };

  const authenticateWithGoogle = async (payload: GoogleAuthPayload): Promise<AuthResult> => {
    try {
      const res = await fetch('/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        return { success: false, error: data.error || 'Google authentication failed' };
      }
      if (data.twoFactorRequired) return { success: false, twoFactorRequired: true };

      saveUserSession(data.user);
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : 'Network error during Google authentication' };
    }
  };

  const signOut = () => {
    setUser(null);
    clearAppLock();
    try {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
      fetch('/api/auth/signout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    } catch (e) {
      console.error('Failed to clear session:', e);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: !!user,
        isLoading,
        signIn,
        verifyTwoFactor,
        signUp,
        signInWithGoogle: authenticateWithGoogle,
        signUpWithGoogle: authenticateWithGoogle,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
