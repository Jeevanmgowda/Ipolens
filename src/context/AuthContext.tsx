'use client';

import React, { createContext, useContext, useState, useEffect } from 'react';
import { User, SignInCredentials, SignUpCredentials, GoogleAuthPayload } from '@/types/auth';
import { clearAppLock } from '@/lib/client/appLock';

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  signIn: (creds: SignInCredentials) => Promise<{ success: boolean; error?: string }>;
  signUp: (creds: SignUpCredentials) => Promise<{ success: boolean; error?: string }>;
  signInWithGoogle: (payload: GoogleAuthPayload) => Promise<{ success: boolean; error?: string }>;
  signUpWithGoogle: (payload: GoogleAuthPayload) => Promise<{ success: boolean; error?: string }>;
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

  const signIn = async (creds: SignInCredentials): Promise<{ success: boolean; error?: string }> => {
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

      saveUserSession(data.user);
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: err instanceof Error ? err.message : 'Network error during sign in' };
    }
  };

  const signUp = async (creds: SignUpCredentials): Promise<{ success: boolean; error?: string }> => {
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

  const authenticateWithGoogle = async (payload: GoogleAuthPayload): Promise<{ success: boolean; error?: string }> => {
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
