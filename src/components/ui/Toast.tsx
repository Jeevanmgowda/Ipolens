'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';

type ToastKind = 'success' | 'error' | 'warning' | 'info';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastOptions {
  action?: ToastAction;
  durationMs?: number;
}

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
  action?: ToastAction;
}

interface ToastApi {
  success: (message: string, options?: ToastOptions) => void;
  error: (message: string, options?: ToastOptions) => void;
  warning: (message: string, options?: ToastOptions) => void;
  info: (message: string, options?: ToastOptions) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const DURATION_MS: Record<ToastKind, number> = { success: 3500, info: 4000, warning: 5000, error: 6000 };
const MAX_VISIBLE = 4;

/** Lightweight toast notifications (no external dependency). */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
  }, []);

  const push = useCallback(
    (kind: ToastKind, message: string, options: ToastOptions = {}) => {
      const id = nextId.current++;
      // The same message again replaces the visible one instead of stacking copies.
      setToasts((prev) => {
        const same = options.action ? [] : prev.filter((t) => t.kind === kind && t.message === message);
        for (const t of same) {
          clearTimeout(timers.current.get(t.id));
          timers.current.delete(t.id);
        }
        return [...prev.filter((t) => !same.includes(t)), { id, kind, message, action: options.action }].slice(-MAX_VISIBLE);
      });
      timers.current.set(id, setTimeout(() => dismiss(id), options.durationMs ?? DURATION_MS[kind]));
    },
    [dismiss]
  );

  useEffect(() => {
    const active = timers.current;
    return () => active.forEach((timer) => clearTimeout(timer));
  }, []);

  const api = React.useMemo<ToastApi>(
    () => ({
      success: (m, o) => push('success', m, o),
      error: (m, o) => push('error', m, o),
      warning: (m, o) => push('warning', m, o),
      info: (m, o) => push('info', m, o),
    }),
    [push]
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed inset-x-0 bottom-4 z-[100] flex flex-col items-center gap-2 px-4 sm:inset-x-auto sm:right-4 sm:items-end"
      >
        {toasts.map((t) => {
          const Icon = t.kind === 'success' ? CheckCircle2 : t.kind === 'info' ? Info : AlertTriangle;
          const tone =
            t.kind === 'success'
              ? 'border-emerald-500/30 text-emerald-200'
              : t.kind === 'error'
                ? 'border-rose-500/40 text-rose-200'
                : t.kind === 'warning'
                  ? 'border-amber-500/40 text-amber-200'
                  : 'border-cyan-500/30 text-cyan-200';
          return (
            <div
              key={t.id}
              role={t.kind === 'error' ? 'alert' : 'status'}
              className={`pointer-events-auto flex w-full max-w-sm items-start gap-2.5 rounded-xl border bg-slate-950/95 px-3.5 py-3 text-sm shadow-2xl backdrop-blur ${tone}`}
            >
              <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p className="flex-1 break-words text-slate-100">{t.message}</p>
              {t.action && (
                <button
                  type="button"
                  onClick={() => {
                    t.action?.onClick();
                    dismiss(t.id);
                  }}
                  className="-my-1 rounded px-2 py-1 font-semibold text-cyan-300 underline-offset-2 hover:underline"
                >
                  {t.action.label}
                </button>
              )}
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                aria-label="Dismiss notification"
                className="rounded p-0.5 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

const noop: ToastApi = { success: () => {}, error: () => {}, warning: () => {}, info: () => {} };

/** Returns the toast API (a no-op outside the provider, e.g. in isolated tests). */
export function useToast(): ToastApi {
  return useContext(ToastContext) ?? noop;
}
