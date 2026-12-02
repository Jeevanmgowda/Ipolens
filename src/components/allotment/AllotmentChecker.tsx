'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  XCircle,
  Clock,
  ExternalLink,
  Search,
  Users,
  Bell,
  ShieldCheck,
  ClipboardPaste,
  Loader2,
  AlertTriangle,
  Smartphone,
  MessageCircle,
  NotebookPen,
  BellRing,
  Trash2,
  Undo2,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/ui/Toast';
import type { AllotmentPhase } from '@/lib/allotmentWindow';
import { scanRegistrarText } from '@/services/allotmentScanner';
import type { AllotmentScanResult } from '@/types/allotment';

/* ----------------------------------------------------------------------------- types */

type Status = 'ALLOTTED' | 'NOT_ALLOTTED' | 'PENDING' | 'MANUAL_VERIFICATION_REQUIRED';

interface IpoOption {
  symbol: string;
  companyName: string;
  series: 'EQ' | 'SME';
  closeDate: string | null;
  allotmentDate: string | null;
  listingDate: string | null;
  registrar: string;
  registrarSlug: string;
  fallbackUrl: string;
  inWindow: boolean;
  published: boolean;
  phase: AllotmentPhase;
  linkLiveAt: string | null;
  canFollow: boolean;
  automaticChecks: boolean;
}

interface CheckResult {
  symbol: string;
  panNumber: string;
  status: Status;
  sharesApplied: number;
  sharesAllotted: number;
  message: string;
  fallbackUrl: string;
  registrar: string;
  source: string;
  checkedAt: string;
  refundAmount?: number;
}

interface FamilyMember extends CheckResult {
  holderName: string;
  relationship: string;
  lots: number;
  blockedAmount: number;
}

interface FamilySummary {
  symbol: string;
  companyName: string;
  allotmentDate: string | null;
  registrar: string;
  fallbackUrl: string;
  members: FamilyMember[];
  totals: {
    applications: number;
    allotted: number;
    notAllotted: number;
    pending: number;
    manual: number;
    sharesAllotted: number;
    investedAtIssuePrice: number;
    refundDue: number;
  };
}

interface AlertSettings {
  phoneMasked: string | null;
  whatsappOptIn: boolean;
  pushDevices: number;
  whatsappConfigured: boolean;
  pushConfigured: boolean;
  accountInDatabase: boolean;
}

type Tab = 'single' | 'family' | 'results' | 'alerts' | 'parser';

type NotedOutcome = 'ALLOTTED' | 'NOT_ALLOTTED' | 'PENDING';

interface ResultApplication {
  id: string;
  holderName: string;
  relationship: string;
  panNumber: string;
  lots: number;
  shares: number;
  blockedAmount: number;
  allotmentStatus: string;
  allottedShares: number;
  recordedByUser: boolean;
}

interface ResultNote {
  id: string;
  applicationId: string | null;
  holderLabel: string;
  outcome: NotedOutcome;
  sharesAllotted: number;
  note: string | null;
  updatedAt: string;
}

const NOTED_LABEL: Record<NotedOutcome, string> = { ALLOTTED: 'Allotted', NOT_ALLOTTED: 'Not allotted', PENDING: 'Pending' };

const STATUS_META: Record<Status, { label: string; tone: string; Icon: React.ComponentType<{ className?: string }> }> = {
  ALLOTTED: { label: 'Allotted', tone: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300', Icon: CheckCircle2 },
  NOT_ALLOTTED: { label: 'Not allotted', tone: 'border-rose-500/40 bg-rose-500/10 text-rose-300', Icon: XCircle },
  PENDING: { label: 'Pending', tone: 'border-amber-500/40 bg-amber-500/10 text-amber-300', Icon: Clock },
  MANUAL_VERIFICATION_REQUIRED: { label: 'Check on registrar site', tone: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300', Icon: ExternalLink },
};

const fmtDate = (d: string | null) => {
  if (!d) return '—';
  const t = new Date(`${d}T00:00:00`);
  return Number.isNaN(t.getTime()) ? d : t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};
/** Short date without the year, e.g. "2 Dec". */
const fmtShortDate = (d: string | null) => {
  if (!d) return '';
  const t = new Date(`${d}T00:00:00`);
  return Number.isNaN(t.getTime()) ? d : t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};
/** Time of day in IST, e.g. "4:42 PM", with the date when it was not today. */
const fmtIstTime = (iso: string, today: string | null) => {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  const time = t.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toUpperCase();
  const day = t.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return day === today ? time : `${time}, ${fmtShortDate(day)}`;
};

/** One line on where the selected IPO is in the allotment cycle. */
function PhaseLine({ ipo, today }: { ipo: IpoOption; today: string | null }) {
  switch (ipo.phase) {
    case 'live':
      return (
        <span className="text-emerald-300">
          Registrar link is live{ipo.linkLiveAt ? ` (seen open at ${fmtIstTime(ipo.linkLiveAt, today)} IST)` : ''}.
        </span>
      );
    case 'due':
      return ipo.allotmentDate === today ? (
        <span className="text-amber-300">Results due today. The registrar link usually opens by evening.</span>
      ) : (
        <span className="text-amber-300">Results should be out. Open the registrar site to check.</span>
      );
    case 'upcoming':
      return <span className="text-slate-300">Allotment on {fmtShortDate(ipo.allotmentDate)}.</span>;
    case 'past':
      return <span className="text-slate-400">Allotment is over. Open the registrar site to check your result.</span>;
    default:
      return <span className="text-slate-400">Allotment date not announced yet.</span>;
  }
}

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function StatusBadge({ status }: { status: Status }) {
  const meta = STATUS_META[status];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${meta.tone}`}>
      <meta.Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {meta.label}
    </span>
  );
}

function RegistrarButton({ href, label = 'Open registrar site' }: { href: string; label?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/10"
    >
      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      {label}
    </a>
  );
}

function followToast(ipo: IpoOption | null, today: string | null): string {
  const outside = ' Turn on push or WhatsApp in Alerts to get it outside IPOLENS.';
  if (!ipo || ipo.phase === 'unknown') return `Alert on. We'll alert you on allotment day and when the registrar link opens.${outside}`;
  if (ipo.phase === 'live') return 'Alert on. The registrar link is already open; you will get an alert with the link shortly.';
  if (ipo.phase === 'due') return `Alert on. We'll alert you as soon as the registrar link opens.${outside}`;
  return `Alert on. We'll alert you on ${ipo.allotmentDate === today ? 'today' : fmtShortDate(ipo.allotmentDate)} and again when the registrar link opens.${outside}`;
}

/* ----------------------------------------------------------------------------- component */

interface AllotmentCheckerProps {
  /** Preselects an IPO (e.g. from /allotment/[symbol]). */
  initialSymbol?: string;
  /** Hides the IPO picker (single-IPO page). */
  lockSymbol?: boolean;
}

export const AllotmentChecker: React.FC<AllotmentCheckerProps> = ({ initialSymbol, lockSymbol = false }) => {
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const toast = useToast();

  const [tab, setTab] = useState<Tab>('single');
  const [ipos, setIpos] = useState<IpoOption[]>([]);
  const [today, setToday] = useState<string | null>(null);
  const [iposLoading, setIposLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [symbol, setSymbol] = useState<string>(initialSymbol?.toUpperCase() ?? '');

  // single check
  const [pan, setPan] = useState('');
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  // family check
  const [family, setFamily] = useState<FamilySummary | null>(null);
  const [familyLoading, setFamilyLoading] = useState(false);
  const [familyError, setFamilyError] = useState<string | null>(null);

  // alerts
  const [alerts, setAlerts] = useState<AlertSettings | null>(null);
  const [phone, setPhone] = useState('');
  const [whatsappOptIn, setWhatsappOptIn] = useState(false);
  const [savingAlerts, setSavingAlerts] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  /** Whether this browser has a push subscription (null until checked or when unsupported). */
  const [pushHere, setPushHere] = useState<boolean | null>(null);

  // results (noted by the user) and the allotment-day alert
  const [following, setFollowing] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [resultApps, setResultApps] = useState<ResultApplication[]>([]);
  const [notes, setNotes] = useState<ResultNote[]>([]);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [appShares, setAppShares] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [noteLabel, setNoteLabel] = useState('');
  const [noteOutcome, setNoteOutcome] = useState<NotedOutcome>('ALLOTTED');
  const [noteShares, setNoteShares] = useState('');
  const [noteText, setNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  // parser
  const [pasteText, setPasteText] = useState('');
  const [scan, setScan] = useState<AllotmentScanResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(initialSymbol ? `/api/allotment/check?symbol=${encodeURIComponent(initialSymbol)}` : '/api/allotment/check')
      .then((r) => r.json())
      .then((json) => {
        if (cancelled || !json?.success) return;
        const list: IpoOption[] = json.data?.ipos ?? [];
        setIpos(list);
        setToday(json.data?.today ?? null);
        setSymbol((current) => current || list.find((i) => i.inWindow)?.symbol || list[0]?.symbol || '');
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIposLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialSymbol]);

  const loadAlerts = useCallback(() => {
    fetch('/api/user/notification-settings')
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (json?.success) {
          setAlerts(json.data);
          setWhatsappOptIn(Boolean(json.data.whatsappOptIn));
        }
      })
      .catch(() => {});
  }, []);

  const checkPushHere = useCallback(async () => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) return setPushHere(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
      setPushHere(Boolean(reg && (await reg.pushManager.getSubscription())));
    } catch {
      setPushHere(null);
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated || tab !== 'alerts') return;
    loadAlerts();
    // Reads the browser's push subscription; state is set after it resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    checkPushHere();
  }, [isAuthenticated, tab, loadAlerts, checkPushHere]);

  const loadResults = useCallback(async (forSymbol: string) => {
    setResultsLoading(true);
    try {
      const res = await fetch(`/api/allotment/notes?symbol=${encodeURIComponent(forSymbol)}`);
      const json = res.ok ? await res.json() : null;
      if (json?.success) {
        setResultApps(json.data.applications ?? []);
        setNotes(json.data.notes ?? []);
        setFollowing(Boolean(json.data.following));
      }
    } catch {
      /* the registrar link still works */
    } finally {
      setResultsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated || !symbol) return;
    // Fetching on symbol change; state is set after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadResults(symbol);
  }, [isAuthenticated, symbol, loadResults]);

  const selected = useMemo(() => ipos.find((i) => i.symbol === symbol) ?? null, [ipos, symbol]);

  const toggleFollow = async () => {
    if (!symbol) return;
    setFollowBusy(true);
    try {
      const res = following
        ? await fetch(`/api/allotment/follow?symbol=${encodeURIComponent(symbol)}`, { method: 'DELETE' })
        : await fetch('/api/allotment/follow', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ symbol }),
          });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        setFollowing(!following);
        toast.success(following ? 'Allotment alert turned off.' : followToast(selected, today));
      } else {
        toast.error(json?.error || 'Could not update the alert.');
      }
    } catch {
      toast.error('Could not reach the server.');
    } finally {
      setFollowBusy(false);
    }
  };

  const postNote = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/allotment/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol, ...body }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) throw new Error(json?.error || 'Could not save the result.');
  };

  const recordApplication = async (app: ResultApplication, outcome: NotedOutcome) => {
    const shares = Number(appShares[app.id] || 0);
    if (outcome === 'ALLOTTED' && !(shares > 0)) {
      toast.error('Enter how many shares were allotted first.');
      return;
    }
    setSavingId(app.id);
    try {
      await postNote({ applicationId: app.id, outcome, sharesAllotted: outcome === 'ALLOTTED' ? shares : 0 });
      toast.success(`${app.holderName}: ${NOTED_LABEL[outcome].toLowerCase()} saved to your applications and portfolio.`);
      await loadResults(symbol);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSavingId(null);
    }
  };

  const removeNote = async (id: string) => {
    setSavingId(id);
    try {
      const res = await fetch(`/api/allotment/notes?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Could not remove the result.');
      await loadResults(symbol);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSavingId(null);
    }
  };

  const saveFreeNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteLabel.trim()) {
      toast.error('Add whose application this is.');
      return;
    }
    setSavingNote(true);
    try {
      await postNote({
        holderLabel: noteLabel.trim(),
        outcome: noteOutcome,
        sharesAllotted: noteOutcome === 'ALLOTTED' ? Number(noteShares || 0) : 0,
        note: noteText.trim() || undefined,
      });
      toast.success('Result noted.');
      setNoteLabel('');
      setNoteShares('');
      setNoteText('');
      await loadResults(symbol);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSavingNote(false);
    }
  };

  /** Opens the results tab with the note form prefilled (from a PAN check or a pasted result). */
  const startNote = (prefill: { label?: string; outcome?: NotedOutcome; shares?: number }) => {
    if (prefill.label) setNoteLabel(prefill.label);
    if (prefill.outcome) setNoteOutcome(prefill.outcome);
    if (prefill.shares !== undefined) setNoteShares(String(prefill.shares));
    setTab('results');
  };


  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? ipos.filter((i) => i.symbol.toLowerCase().includes(q) || i.companyName.toLowerCase().includes(q)) : ipos;
    return list.slice(0, 60);
  }, [ipos, query]);

  const selectIpo = (s: string) => {
    if (s === symbol) return;
    setSymbol(s);
    // Clear the previous IPO's per-user state until loadResults fills it for the new one.
    setFollowing(false);
    setResultApps([]);
    setNotes([]);
    setResult(null);
    setCheckError(null);
    setFamily(null);
    setFamilyError(null);
  };

  const runSingleCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!symbol) return;
    const cleanPan = pan.trim().toUpperCase();
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cleanPan)) {
      setCheckError('PAN must look like ABCDE1234F.');
      return;
    }
    setChecking(true);
    setCheckError(null);
    setResult(null);
    try {
      const res = await fetch('/api/allotment/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol, pan: cleanPan }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setResult(json.data);
        setPan('');
      } else {
        setCheckError(json.error || 'The check could not be completed.');
      }
    } catch {
      setCheckError('Could not reach the server. Use the registrar link instead.');
    } finally {
      setChecking(false);
    }
  };

  const runFamilyCheck = async () => {
    if (!symbol) return;
    setFamilyLoading(true);
    setFamilyError(null);
    setFamily(null);
    try {
      const res = await fetch('/api/allotment/check-family', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setFamily(json.data);
        const t = json.data.totals;
        if (t.allotted + t.notAllotted > 0) toast.success(`${t.allotted} of ${t.applications} applications allotted.`);
      } else {
        setFamilyError(json.error || 'The family check could not be completed.');
      }
    } catch {
      setFamilyError('Could not reach the server. Use the registrar link instead.');
    } finally {
      setFamilyLoading(false);
    }
  };

  const saveWhatsApp = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAlerts(true);
    try {
      const res = await fetch('/api/user/notification-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: phone.trim() || undefined, whatsappOptIn }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        toast.success(whatsappOptIn ? 'WhatsApp alerts are on.' : 'WhatsApp alerts are off.');
        setPhone('');
        loadAlerts();
      } else {
        toast.error(json.error || 'Could not save your alert settings.');
      }
    } catch {
      toast.error('Could not reach the server.');
    } finally {
      setSavingAlerts(false);
    }
  };

  const enablePush = async () => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      toast.error('This browser does not support push notifications.');
      return;
    }
    setPushBusy(true);
    try {
      const cfg = await (await fetch('/api/push/subscribe')).json();
      if (!cfg?.configured || !cfg.publicKey) {
        toast.info('Push alerts are not set up on this server yet.');
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        toast.info('Notifications are blocked for this site in your browser settings.');
        return;
      }
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ||
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(cfg.publicKey) as BufferSource }));
      const res = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sub.toJSON()),
      });
      if (res.ok) {
        toast.success('Push alerts are on for this browser.');
        loadAlerts();
        setPushHere(true);
      } else {
        toast.error('Could not register this browser for alerts.');
      }
    } catch {
      toast.error('Could not turn on push alerts.');
    } finally {
      setPushBusy(false);
    }
  };

  const disablePush = async () => {
    setPushBusy(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        await fetch('/api/push/subscribe', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      toast.success('Push alerts are off for this browser.');
      loadAlerts();
      checkPushHere();
    } catch {
      toast.error('Could not turn off push alerts.');
    } finally {
      setPushBusy(false);
    }
  };

  const tabs: Array<{ id: Tab; label: string; Icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'single', label: 'Check a PAN', Icon: Search },
    { id: 'family', label: 'Family check', Icon: Users },
    { id: 'results', label: 'My results', Icon: NotebookPen },
    { id: 'alerts', label: 'Alerts', Icon: Bell },
    { id: 'parser', label: 'Paste result', Icon: ClipboardPaste },
  ];

  const signInPrompt = (
    <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4 text-sm text-slate-300">
      <Link href="/signin" className="font-semibold text-cyan-300 underline underline-offset-2">
        Sign in
      </Link>{' '}
      to check allotment for your own PAN or your family&rsquo;s. You can always check on the registrar&rsquo;s site
      {selected ? (
        <>
          {' '}
          — <RegistrarButton href={selected.fallbackUrl} label={selected.registrar} />
        </>
      ) : (
        '.'
      )}
    </div>
  );

  /* ------------------------------------------------------------------ render */
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-bold text-white">Allotment check</h2>
        <p className="text-sm text-slate-400">
          Check PAN allotment status or open the registrar portal.
        </p>
      </div>

      {/* IPO picker */}
      <section className="space-y-3 rounded-2xl border border-white/10 bg-slate-900/60 p-4 sm:p-5">
        {!lockSymbol && (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <label htmlFor="ipo-search" className="sr-only">
              Search IPOs
            </label>
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
              <input
                id="ipo-search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search recent IPOs by name or symbol"
                className="w-full rounded-xl border border-white/10 bg-slate-950 py-2.5 pl-9 pr-3 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>
            <label htmlFor="ipo-select" className="sr-only">
              IPO
            </label>
            <select
              id="ipo-select"
              value={symbol}
              onChange={(e) => selectIpo(e.target.value)}
              disabled={iposLoading || !filtered.length}
              className="w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-cyan-500 focus:outline-none sm:w-80"
            >
              {iposLoading && <option>Loading IPOs…</option>}
              {!iposLoading && !filtered.length && <option value="">No matching IPOs</option>}
              {filtered.some((i) => i.inWindow) && (
                <optgroup label="Allotment open now">
                  {filtered
                    .filter((i) => i.inWindow)
                    .map((i) => (
                      <option key={i.symbol} value={i.symbol}>
                        {i.companyName} ({i.symbol})
                      </option>
                    ))}
                </optgroup>
              )}
              {filtered.some((i) => !i.inWindow) && (
                <optgroup label="Recent IPOs">
                  {filtered
                    .filter((i) => !i.inWindow)
                    .map((i) => (
                      <option key={i.symbol} value={i.symbol}>
                        {i.companyName} ({i.symbol})
                      </option>
                    ))}
                </optgroup>
              )}
            </select>
          </div>
        )}

        {selected ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="truncate text-base font-semibold text-white">
                {selected.companyName} <span className="font-mono text-xs text-slate-400">{selected.symbol}</span>
                {selected.series === 'SME' && <span className="ml-2 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-300">SME</span>}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Allotment {fmtDate(selected.allotmentDate)} · Listing {fmtDate(selected.listingDate)} · Registrar: {selected.registrar}
              </p>
              <p className="mt-1 text-xs">
                <PhaseLine ipo={selected} today={today} />
                {isAuthenticated && following && selected.phase !== 'live' && selected.phase !== 'past' && (
                  <span className="text-slate-400"> You&rsquo;ll be alerted when the registrar link opens.</span>
                )}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {isAuthenticated && (selected.canFollow || following) && (
                <button
                  type="button"
                  onClick={toggleFollow}
                  disabled={followBusy}
                  aria-pressed={following}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-50 ${
                    following
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                      : 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300 hover:bg-cyan-500/20'
                  }`}
                >
                  {following ? <BellRing className="h-3.5 w-3.5" aria-hidden="true" /> : <Bell className="h-3.5 w-3.5" aria-hidden="true" />}
                  {following ? 'Alert on: link opening' : 'Alert me when link opens'}
                </button>
              )}
              <RegistrarButton href={selected.fallbackUrl} />
            </div>
          </div>
        ) : (
          !iposLoading && <p className="text-sm text-slate-400">No IPO selected.</p>
        )}
      </section>

      {/* Tabs */}
      <div role="tablist" aria-label="Allotment tools" className="flex gap-1 overflow-x-auto no-scrollbar rounded-xl border border-white/10 bg-slate-900/80 p-1">
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition ${
              tab === id ? 'bg-cyan-500 text-black' : 'text-slate-400 hover:bg-white/5 hover:text-white'
            }`}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>

      {/* Single PAN */}
      {tab === 'single' && (
        <section className="space-y-4">
          <p className="flex items-start gap-2 rounded-xl border border-emerald-500/20 bg-emerald-950/20 p-3 text-xs text-slate-300">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
            You can check your own PAN or a family PAN saved in Family PANs. The PAN is sent only to this IPO&rsquo;s
            registrar, isn&rsquo;t stored by the check, and is shown masked.
          </p>
          {authLoading ? null : !isAuthenticated ? (
            signInPrompt
          ) : (
            <form onSubmit={runSingleCheck} className="flex flex-col gap-3 sm:flex-row">
              <label htmlFor="pan-input" className="sr-only">
                PAN
              </label>
              <input
                id="pan-input"
                value={pan}
                onChange={(e) => setPan(e.target.value.toUpperCase())}
                maxLength={10}
                autoComplete="off"
                spellCheck={false}
                placeholder="PAN (e.g. ABCDE1234F)"
                className="flex-1 rounded-xl border border-white/10 bg-slate-950 px-3 py-2.5 font-mono text-sm uppercase tracking-wider text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={checking || !symbol}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-500 px-5 py-2.5 text-sm font-semibold text-black hover:bg-cyan-400 disabled:opacity-50"
              >
                {checking ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}
                Check allotment
              </button>
            </form>
          )}

          {checkError && (
            <p role="alert" className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {checkError}
            </p>
          )}

          {result && (
            <div className="space-y-3 rounded-2xl border border-white/10 bg-slate-900/70 p-4 sm:p-5" aria-live="polite">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs text-slate-400">
                    {result.symbol} · PAN <span className="font-mono">{result.panNumber}</span>
                  </p>
                  <div className="mt-1.5">
                    <StatusBadge status={result.status} />
                  </div>
                </div>
                {result.status === 'ALLOTTED' && (
                  <p className="text-right">
                    <span className="block text-2xl font-bold text-emerald-300">{result.sharesAllotted}</span>
                    <span className="text-xs text-slate-400">shares allotted</span>
                  </p>
                )}
              </div>
              <p className="text-sm text-slate-300">{result.message}</p>
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                <RegistrarButton href={result.fallbackUrl} label={`Verify on ${result.registrar}`} />
                <button
                  type="button"
                  onClick={() =>
                    startNote({
                      label: `PAN ${result.panNumber}`,
                      outcome: result.status === 'NOT_ALLOTTED' ? 'NOT_ALLOTTED' : 'ALLOTTED',
                      shares: result.status === 'ALLOTTED' ? result.sharesAllotted : undefined,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
                >
                  <NotebookPen className="h-3.5 w-3.5" aria-hidden="true" /> Note this result
                </button>
                <span>Checked {new Date(result.checkedAt).toLocaleString('en-IN')}</span>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Family */}
      {tab === 'family' && (
        <section className="space-y-4">
          <p className="text-sm text-slate-400">
            Checks every application you recorded for this IPO in Family PANs, one family member at a time. Final results
            are saved to your applications and portfolio, and you get one alert per result.
          </p>
          {authLoading ? null : !isAuthenticated ? (
            signInPrompt
          ) : (
            <button
              type="button"
              onClick={runFamilyCheck}
              disabled={familyLoading || !symbol}
              className="inline-flex items-center gap-2 rounded-xl bg-cyan-500 px-5 py-2.5 text-sm font-semibold text-black hover:bg-cyan-400 disabled:opacity-50"
            >
              {familyLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Users className="h-4 w-4" aria-hidden="true" />}
              Check my family&rsquo;s applications
            </button>
          )}

          {familyError && (
            <p role="alert" className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {familyError}{' '}
                <Link href="/?tab=pans" className="text-cyan-300 underline underline-offset-2">
                  Go to Family PANs
                </Link>
              </span>
            </p>
          )}

          {family && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ['Applications', String(family.totals.applications)],
                  ['Allotted', String(family.totals.allotted)],
                  ['Shares allotted', String(family.totals.sharesAllotted)],
                  ['Refund due', inr(family.totals.refundDue)],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-xl border border-white/10 bg-slate-900/70 p-3">
                    <p className="text-[11px] text-slate-400">{label}</p>
                    <p className="mt-1 text-lg font-bold text-white">{value}</p>
                  </div>
                ))}
              </div>
              <div className="overflow-x-auto rounded-xl border border-white/10">
                <table className="w-full min-w-[560px] text-left text-sm">
                  <thead className="bg-slate-900/80 text-xs text-slate-400">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">Member</th>
                      <th scope="col" className="px-3 py-2 font-medium">PAN</th>
                      <th scope="col" className="px-3 py-2 font-medium">Status</th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">Shares</th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">Blocked</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {family.members.map((m, i) => (
                      <tr key={`${m.panNumber}-${i}`} className="text-slate-200">
                        <td className="px-3 py-2">
                          <span className="block max-w-[180px] truncate">{m.holderName}</span>
                          <span className="text-[11px] text-slate-500">{m.relationship}</span>
                        </td>
                        <td className="px-3 py-2 font-mono text-xs">{m.panNumber}</td>
                        <td className="px-3 py-2">
                          <StatusBadge status={m.status} />
                        </td>
                        <td className="px-3 py-2 text-right">{m.status === 'ALLOTTED' ? m.sharesAllotted : '—'}</td>
                        <td className="px-3 py-2 text-right">{inr(m.blockedAmount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(family.totals.manual > 0 || family.totals.pending > 0) && (
                <p className="text-xs text-slate-400">
                  Some results need the registrar&rsquo;s site or aren&rsquo;t published yet.{' '}
                  <RegistrarButton href={family.fallbackUrl} label={`Open ${family.registrar}`} />{' '}
                  then{' '}
                  <button type="button" onClick={() => setTab('results')} className="font-semibold text-cyan-300 underline underline-offset-2">
                    note each result
                  </button>
                  .
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {/* My results */}
      {tab === 'results' && (
        <section className="space-y-4">
          <p className="text-sm text-slate-400">
            Save registrar results here to update applications and portfolio.
            {selected && (
              <>
                {' '}
                <RegistrarButton href={selected.fallbackUrl} label={`Open ${selected.registrar}`} />
              </>
            )}
          </p>
          {authLoading ? null : !isAuthenticated ? (
            signInPrompt
          ) : resultsLoading && !resultApps.length && !notes.length ? (
            <div className="flex items-center gap-2 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading your results…
            </div>
          ) : (
            <>
              {resultApps.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-white">Your recorded applications</h3>
                  <ul className="space-y-2">
                    {resultApps.map((app) => {
                      const status = (['ALLOTTED', 'NOT_ALLOTTED'].includes(app.allotmentStatus) ? app.allotmentStatus : 'PENDING') as Status;
                      const linkedNote = notes.find((n) => n.applicationId === app.id);
                      return (
                        <li
                          key={app.id}
                          className="flex flex-col gap-3 rounded-xl border border-white/10 bg-slate-900/60 p-3 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-slate-100">
                              {app.holderName} <span className="font-mono text-xs text-slate-400">{app.panNumber}</span>
                            </p>
                            <p className="mt-0.5 text-xs text-slate-500">
                              {app.relationship} · {app.shares} shares applied · {inr(app.blockedAmount)} blocked
                            </p>
                            <div className="mt-1.5 flex items-center gap-2">
                              <StatusBadge status={status} />
                              {status === 'ALLOTTED' && <span className="text-xs text-emerald-300">{app.allottedShares} shares</span>}
                              {app.recordedByUser && <span className="text-[11px] text-slate-500">noted by you</span>}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <label htmlFor={`shares-${app.id}`} className="sr-only">
                              Shares allotted to {app.holderName}
                            </label>
                            <input
                              id={`shares-${app.id}`}
                              type="number"
                              inputMode="numeric"
                              min={1}
                              max={app.shares}
                              value={appShares[app.id] ?? ''}
                              onChange={(e) => setAppShares((s) => ({ ...s, [app.id]: e.target.value }))}
                              placeholder="Shares"
                              className="w-24 rounded-lg border border-white/10 bg-slate-950 px-2 py-1.5 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={savingId === app.id}
                              onClick={() => recordApplication(app, 'ALLOTTED')}
                              className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-black hover:bg-emerald-400 disabled:opacity-50"
                            >
                              Allotted
                            </button>
                            <button
                              type="button"
                              disabled={savingId === app.id}
                              onClick={() => recordApplication(app, 'NOT_ALLOTTED')}
                              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                            >
                              Not allotted
                            </button>
                            {linkedNote && app.recordedByUser && (
                              <button
                                type="button"
                                disabled={savingId === linkedNote.id}
                                onClick={() => removeNote(linkedNote.id)}
                                title="Undo the result you noted"
                                className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1.5 text-xs text-slate-300 hover:bg-white/5 disabled:opacity-50"
                              >
                                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" /> Undo
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              <form onSubmit={saveFreeNote} className="space-y-3 rounded-2xl border border-white/10 bg-slate-900/70 p-4">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
                  <NotebookPen className="h-4 w-4 text-cyan-400" aria-hidden="true" /> Note a result
                </h3>
                <p className="text-xs text-slate-500">
                  For applications you didn&rsquo;t record in IPOLENS. Use a name or a masked PAN; full PANs are masked automatically.
                </p>
                <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
                  <label className="sr-only" htmlFor="note-label">
                    Whose application
                  </label>
                  <input
                    id="note-label"
                    value={noteLabel}
                    onChange={(e) => setNoteLabel(e.target.value)}
                    maxLength={128}
                    placeholder="Whose application (e.g. Mom, Zerodha)"
                    className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                  />
                  <label className="sr-only" htmlFor="note-outcome">
                    Result
                  </label>
                  <select
                    id="note-outcome"
                    value={noteOutcome}
                    onChange={(e) => setNoteOutcome(e.target.value as NotedOutcome)}
                    className="rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="ALLOTTED">Allotted</option>
                    <option value="NOT_ALLOTTED">Not allotted</option>
                    <option value="PENDING">Not published yet</option>
                  </select>
                  <label className="sr-only" htmlFor="note-shares">
                    Shares allotted
                  </label>
                  <input
                    id="note-shares"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    value={noteShares}
                    onChange={(e) => setNoteShares(e.target.value)}
                    disabled={noteOutcome !== 'ALLOTTED'}
                    placeholder="Shares"
                    className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-40 sm:w-28"
                  />
                </div>
                <label className="sr-only" htmlFor="note-text">
                  Note
                </label>
                <textarea
                  id="note-text"
                  rows={2}
                  maxLength={500}
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  placeholder="Note (optional), e.g. application number or refund date"
                  className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={savingNote || !symbol}
                  className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-black hover:bg-cyan-400 disabled:opacity-50"
                >
                  {savingNote && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  Save result
                </button>
              </form>

              {notes.filter((n) => !n.applicationId).length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-white">Your noted results</h3>
                  <ul className="space-y-2">
                    {notes
                      .filter((n) => !n.applicationId)
                      .map((n) => (
                        <li key={n.id} className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-slate-900/60 p-3">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-slate-100">{n.holderLabel}</p>
                            <div className="mt-1 flex items-center gap-2">
                              <StatusBadge status={n.outcome} />
                              {n.outcome === 'ALLOTTED' && <span className="text-xs text-emerald-300">{n.sharesAllotted} shares</span>}
                            </div>
                            {n.note && <p className="mt-1.5 whitespace-pre-wrap break-words text-xs text-slate-400">{n.note}</p>}
                            <p className="mt-1 text-[11px] text-slate-600">Noted {new Date(n.updatedAt).toLocaleString('en-IN')}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeNote(n.id)}
                            disabled={savingId === n.id}
                            aria-label={`Delete the result for ${n.holderLabel}`}
                            className="rounded-lg p-1.5 text-slate-500 hover:bg-white/5 hover:text-rose-300 disabled:opacity-50"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* Alerts */}
      {tab === 'alerts' && (
        <section className="space-y-4">
          <p className="text-sm text-slate-400">
            For every IPO you applied to or chose &ldquo;Alert me when link opens&rdquo; for, you get an alert on the
            morning of allotment day, and another with the registrar link as soon as the registrar opens its results
            (or by 6 PM if the opening can&rsquo;t be seen). Recorded applications also get one alert once their
            result is known. Alerts appear in the bell menu; turn on push or WhatsApp to get them anywhere.
          </p>
          {authLoading ? null : !isAuthenticated ? (
            signInPrompt
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-3 rounded-2xl border border-white/10 bg-slate-900/70 p-4">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Smartphone className="h-4 w-4 text-cyan-400" aria-hidden="true" /> Browser push
                </h3>
                <p className="text-xs text-slate-400">
                  {pushHere ? 'On for this browser.' : pushHere === false ? 'Off for this browser.' : ''}
                  {alerts ? ` ${alerts.pushDevices || 'No'} browser${alerts.pushDevices === 1 ? '' : 's'} registered in total.` : ''}
                  {alerts && !alerts.pushConfigured && ' Push alerts are not set up on this server yet.'}
                </p>
                {pushHere ? (
                  <button
                    type="button"
                    onClick={disablePush}
                    disabled={pushBusy}
                    className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-50"
                  >
                    {pushBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    Turn off push for this browser
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={enablePush}
                    disabled={pushBusy || (alerts !== null && !alerts.pushConfigured)}
                    className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-black hover:bg-cyan-400 disabled:opacity-50"
                  >
                    {pushBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    Turn on push for this browser
                  </button>
                )}
              </div>

              <form onSubmit={saveWhatsApp} className="space-y-3 rounded-2xl border border-white/10 bg-slate-900/70 p-4">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
                  <MessageCircle className="h-4 w-4 text-emerald-400" aria-hidden="true" /> WhatsApp
                </h3>
                <p className="text-xs text-slate-400">
                  {alerts?.phoneMasked ? `Number on file: ${alerts.phoneMasked}.` : 'No number on file.'}
                  {alerts && !alerts.whatsappConfigured && ' WhatsApp sending is not set up on this server yet; your preference is saved for when it is.'}
                </p>
                <label htmlFor="wa-phone" className="sr-only">
                  Mobile number
                </label>
                <input
                  id="wa-phone"
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder={alerts?.phoneMasked ? 'Change number (optional)' : 'Mobile number (10 digits)'}
                  className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                />
                <label className="flex items-center gap-2 text-xs text-slate-300">
                  <input type="checkbox" checked={whatsappOptIn} onChange={(e) => setWhatsappOptIn(e.target.checked)} />
                  Send me allotment alerts on WhatsApp
                </label>
                <button
                  type="submit"
                  disabled={savingAlerts}
                  className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-black hover:bg-emerald-400 disabled:opacity-50"
                >
                  {savingAlerts && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  Save WhatsApp preference
                </button>
              </form>
            </div>
          )}
        </section>
      )}

      {/* Parser */}
      {tab === 'parser' && (
        <section className="space-y-3">
          <p className="text-sm text-slate-400">
            Paste the result text you copied from a registrar page to read the status. Nothing you paste leaves your browser.
          </p>
          <label htmlFor="paste" className="sr-only">
            Registrar result text
          </label>
          <textarea
            id="paste"
            rows={6}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="Paste the registrar's result here"
            className="w-full rounded-xl border border-white/10 bg-slate-950 p-3 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setScan(pasteText.trim() ? scanRegistrarText(pasteText.slice(0, 20000)) : null)}
            className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-black hover:bg-cyan-400"
          >
            <ClipboardPaste className="h-3.5 w-3.5" aria-hidden="true" /> Read result
          </button>
          {scan && (
            <div className="rounded-xl border border-white/10 bg-slate-900/70 p-4 text-sm text-slate-200">
              <p>
                Status: <strong>{scan.status}</strong>
                {scan.sharesAllotted !== undefined && <> · {scan.sharesAllotted} shares allotted</>}
              </p>
              <p className="mt-1 text-xs text-slate-500">Confidence {Math.round(scan.rawConfidence * 100)}%</p>
              {isAuthenticated && (scan.status === 'Allotted' || scan.status === 'Not Allotted') && (
                <button
                  type="button"
                  onClick={() =>
                    startNote({
                      label: scan.panMatched ? `PAN ${scan.panMatched}` : undefined,
                      outcome: scan.status === 'Allotted' ? 'ALLOTTED' : 'NOT_ALLOTTED',
                      shares: scan.status === 'Allotted' ? scan.sharesAllotted : undefined,
                    })
                  }
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
                >
                  <NotebookPen className="h-3.5 w-3.5" aria-hidden="true" /> Save as my result
                </button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
};

export default AllotmentChecker;
