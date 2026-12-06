'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/ui/Toast';
import {
  enablePushNotifications,
  getCurrentPushSubscription,
  isIosDevice,
  isPushSupported,
  isStandalonePwa,
  pushErrorMessage,
} from '@/lib/client/webPush';
import {
  Bell,
  BellRing,
  X,
  TrendingUp,
  Lock,
  CheckCircle2,
  ScanSearch,
  Check,
  CheckCheck,
  ExternalLink,
  Trash2,
} from 'lucide-react';

interface NotificationItem {
  id: string;
  type: string;
  title: string;
  message: string;
  symbol?: string;
  read: boolean;
  createdAt: string;
  metadata?: { url?: string | null; registrarUrl?: string | null; registrarName?: string | null; phase?: string | null } | null;
}

/** How often the bell re-checks while the tab is visible (allotment alerts arrive from the server cron). */
const POLL_MS = 60_000;
const ALLOTMENT_TYPES = new Set(['ALLOTMENT_OUT', 'ALLOTMENT_RESULT']);
const isHttps = (u?: string | null): u is string => Boolean(u && /^https:\/\/[^\s]+$/.test(u));
const isLocalPath = (u?: string | null): u is string => Boolean(u && u.startsWith('/') && !u.startsWith('//'));

/** The registrar link is a button below the message; drop the raw URL sentence from the text. */
const tidyMessage = (m: string) =>
  m
    .replace(/\s*Check on [^:]+:\s*https?:\/\/\S+/gi, '')
    .replace(/\s*https?:\/\/\S+/g, '')
    .replace(/\s*\(formerly [^)]*\)/gi, '')
    .replace(/\s*\(seen at [^)]*\)/gi, '')
    .trim();

/** "2 Dec, 4:42 PM" in IST (alerts are about Indian market times). */
const fmtWhen = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const opts = { timeZone: 'Asia/Kolkata' } as const;
  return `${d.toLocaleDateString('en-IN', { ...opts, day: 'numeric', month: 'short' })}, ${d
    .toLocaleTimeString('en-IN', { ...opts, hour: 'numeric', minute: '2-digit', hour12: true })
    .toUpperCase()}`;
};

interface NotificationDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onCountChange?: (unreadCount: number) => void;
}

export const NotificationDrawer: React.FC<NotificationDrawerProps> = ({
  isOpen,
  onClose,
  onCountChange,
}) => {
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [pushState, setPushState] = useState<'loading' | 'on' | 'off' | 'ios-install' | 'unsupported'>('loading');
  const [pushPublicKey, setPushPublicKey] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const { isAuthenticated } = useAuth();
  const toast = useToast();
  /** Ids already shown, so a poll only announces alerts that are new since the last load. */
  const seenIds = useRef<Set<string> | null>(null);
  const probeSeq = useRef(0);

  useEffect(() => {
    if (!isOpen || !isAuthenticated) return;
    let active = true;
    const seq = ++probeSeq.current;
    (async () => {
      if (!isPushSupported()) {
        if (active && seq === probeSeq.current) {
          setPushState(isIosDevice() && !isStandalonePwa() ? 'ios-install' : 'unsupported');
        }
        return;
      }
      const sub = await getCurrentPushSubscription();
      const subscribeUrl = sub
        ? `/api/push/subscribe?endpoint=${encodeURIComponent(sub.endpoint)}`
        : '/api/push/subscribe';
      const cfg = await fetch(subscribeUrl)
        .then((r) => r.json())
        .catch(() => null);
      if (!active || seq !== probeSeq.current) return;
      if (!cfg?.configured || !cfg.publicKey) {
        setPushPublicKey(null);
        setPushState('unsupported');
      } else {
        setPushPublicKey(cfg.publicKey);
        setPushState(sub && cfg.registered ? 'on' : 'off');
      }
    })();
    return () => {
      active = false;
    };
  }, [isOpen, isAuthenticated]);

  const handleEnablePush = async () => {
    probeSeq.current += 1;
    setPushBusy(true);
    try {
      await enablePushNotifications(pushPublicKey);
      setPushState('on');
      toast.success('Mobile & browser push alerts enabled.');
    } catch (err) {
      toast.error(pushErrorMessage(err));
    } finally {
      setPushBusy(false);
    }
  };

  const fetchNotifications = async () => {
    try {
      const res = await fetch('/api/notifications');
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        const items = json.data as NotificationItem[];
        if (seenIds.current) {
          const fresh = items.filter((n) => !n.read && !seenIds.current!.has(n.id) && ALLOTMENT_TYPES.has(n.type));
          for (const n of fresh.slice(0, 3)) toast.info(`${n.title}. Open the bell for the registrar link.`);
        }
        seenIds.current = new Set(items.map((n) => n.id));
        setNotifications(items);
      }
    } catch (err) {
      console.error('Failed to fetch notifications:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isAuthenticated) return;
    // Loads from the server; state is set after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchNotifications();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') fetchNotifications();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') fetchNotifications();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // fetchNotifications only reads state setters and refs; re-run on open/close and sign-in changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, isAuthenticated]);

  // Keep the bell badge in step with the list after every local change.
  useEffect(() => {
    if (!loading) onCountChange?.(notifications.filter((n) => !n.read).length);
    // onCountChange is a parent setter; re-run only when the list changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notifications, loading]);

  const markRead = async (body: { action: 'markRead'; id: string } | { action: 'markAllRead' }) => {
    setNotifications((prev) => prev.map((n) => (body.action === 'markAllRead' || n.id === body.id ? { ...n, read: true } : n)));
    try {
      await fetch('/api/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (err) {
      console.error(err);
    }
  };

  const remove = async (body: { action: 'delete'; id: string } | { action: 'deleteAll' }) => {
    const before = notifications;
    setNotifications((prev) => (body.action === 'deleteAll' ? [] : prev.filter((n) => n.id !== body.id)));
    try {
      const res = await fetch('/api/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      setNotifications(before);
      toast.error('Could not delete. Try again.');
    }
  };

  const clearAll = () => {
    if (notifications.length > 1 && !confirm(`Delete all ${notifications.length} notifications?`)) return;
    void remove({ action: 'deleteAll' });
  };

  const unreadCount = notifications.filter((n) => !n.read).length;

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="relative w-full max-w-md h-full bg-surface border-l border-white/10 shadow-2xl flex flex-col justify-between overflow-hidden">
        {/* Drawer Header */}
        <div className="p-4 sm:p-5 border-b border-white/10 bg-slate-950/80 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400">
              <Bell className="w-4 h-4" />
            </div>
            <h3 className="text-sm font-semibold text-white">
              Notifications
              {unreadCount > 0 && <span className="ml-2 text-[11px] font-medium text-cyan-400">{unreadCount} new</span>}
            </h3>
          </div>

          <button
            onClick={onClose}
            aria-label="Close notifications"
            className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {isAuthenticated && (pushState === 'off' || pushState === 'ios-install') && (
          <div className="px-4 py-2.5 border-b border-white/10 bg-cyan-500/5 flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-slate-300 min-w-0">
              <BellRing className="w-3.5 h-3.5 text-cyan-400 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {pushState === 'ios-install'
                  ? 'iPhone/iPad: Share → Add to Home Screen for push alerts'
                  : 'Get mobile & browser push alerts'}
              </span>
            </div>
            {pushState === 'off' && (
              <button
                type="button"
                disabled={pushBusy}
                onClick={handleEnablePush}
                className="shrink-0 rounded-lg bg-cyan-500/20 border border-cyan-500/30 px-2.5 py-1 text-[11px] font-semibold text-cyan-300 hover:bg-cyan-500/30 disabled:opacity-50 cursor-pointer"
              >
                {pushBusy ? 'Enabling…' : 'Enable'}
              </button>
            )}
          </div>
        )}

        {notifications.length > 0 && (
          <div className="px-4 py-2 border-b border-white/5 flex items-center justify-end gap-4 text-[11px] font-semibold">
            {unreadCount > 0 && (
              <button
                onClick={() => markRead({ action: 'markAllRead' })}
                className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300 cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" /> Mark all read
              </button>
            )}
            <button onClick={clearAll} className="inline-flex items-center gap-1 text-slate-400 hover:text-rose-300 cursor-pointer">
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" /> Clear all
            </button>
          </div>
        )}

        {/* Drawer Content Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {loading && isAuthenticated ? (
                <div className="space-y-2">
                  {[1, 2, 3].map((i) => (
                    <div key={i} className="h-20 rounded-xl bg-slate-900/60 animate-pulse border border-white/5" />
                  ))}
                </div>
              ) : notifications.length === 0 ? (
                <div className="text-center py-12 text-slate-500 text-xs">
                  No notifications
                </div>
              ) : (
                notifications.map((notif) => {
                  return (
                    <div
                      key={notif.id}
                      className={`p-3.5 rounded-xl border transition ${
                        notif.read
                          ? 'bg-slate-900/40 border-white/5 text-slate-400'
                          : 'bg-slate-900/90 border-cyan-500/30 text-white'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {notif.type === 'GMP_JUMP' ? (
                            <span className="p-1 rounded bg-amber-500/20 text-amber-400">
                              <TrendingUp className="w-3.5 h-3.5" />
                            </span>
                          ) : ALLOTMENT_TYPES.has(notif.type) ? (
                            <span className="p-1 rounded bg-emerald-500/20 text-emerald-400">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            </span>
                          ) : notif.type === 'LOCKIN_EXPIRY' ? (
                            <span className="p-1 rounded bg-purple-500/20 text-purple-400">
                              <Lock className="w-3.5 h-3.5" />
                            </span>
                          ) : (
                            <span className="p-1 rounded bg-cyan-500/20 text-cyan-400">
                              <ScanSearch className="w-3.5 h-3.5" />
                            </span>
                          )}
                          <h4 className="text-xs font-semibold">{notif.title}</h4>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {!notif.read && (
                            <button
                              onClick={() => markRead({ action: 'markRead', id: notif.id })}
                              title="Mark as read"
                              aria-label="Mark as read"
                              className="p-1 rounded text-cyan-400 hover:bg-white/5 hover:text-cyan-300 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            onClick={() => remove({ action: 'delete', id: notif.id })}
                            title="Delete"
                            aria-label="Delete notification"
                            className="p-1 rounded text-slate-500 hover:bg-white/5 hover:text-rose-300 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {tidyMessage(notif.message) && <p className="text-xs mt-1.5 text-slate-300 leading-relaxed">{tidyMessage(notif.message)}</p>}

                      {(isHttps(notif.metadata?.registrarUrl) || isLocalPath(notif.metadata?.url)) && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {isHttps(notif.metadata?.registrarUrl) && (
                            <a
                              href={notif.metadata!.registrarUrl!}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/20"
                            >
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              {notif.metadata?.registrarName ? notif.metadata.registrarName.replace(/\s*\(formerly[^)]*\)/i, '') : 'Registrar site'}
                            </a>
                          )}
                          {isLocalPath(notif.metadata?.url) && (
                            <Link
                              href={notif.metadata!.url!}
                              onClick={onClose}
                              className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-1 text-[11px] font-semibold text-cyan-300 hover:bg-cyan-500/20"
                            >
                              {notif.type === 'ALLOTMENT_OUT' ? 'Check allotment' : 'Open'}
                            </Link>
                          )}
                        </div>
                      )}

                      <div className="flex items-center justify-between mt-2 pt-2 border-t border-white/5 text-[11px] text-slate-500">
                        {notif.symbol ? (
                          <span className="font-mono text-cyan-400 font-semibold">{notif.symbol}</span>
                        ) : (
                          <span>General</span>
                        )}
                        <span>{fmtWhen(notif.createdAt)}</span>
                      </div>
                    </div>
                  );
                })
              )}
        </div>

        {/* Drawer Footer */}
        <div className="px-4 py-3 border-t border-white/10 text-[11px] flex justify-end">
          <Link href="/settings#notifications" onClick={onClose} className="font-semibold text-cyan-400 hover:text-cyan-300">
            Alert settings
          </Link>
        </div>
      </div>
    </div>
  );
};
