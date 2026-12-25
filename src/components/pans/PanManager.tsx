'use client';

import React, { useState, useEffect } from 'react';
import { FamilyPanProfile, PanRelationship } from '@/types/pan';
import { maskPan, isValidPan } from '@/services/duplicateEnforcer';
import { useToast } from '@/components/ui/Toast';
import { UNDO_WINDOW_MS, flushPendingDeletes, scheduleDelete, useHiddenIds } from '@/lib/client/pendingDeletes';

/** The sample-family loader writes invented PANs, so it is a development aid only. */
const SHOW_SAMPLE_LOADER = process.env.NODE_ENV !== 'production';
import {
  Users,
  UserPlus,
  Trash2,
  ShieldCheck,
  AlertTriangle,
  Building2,
  CheckCircle2,
  CreditCard,
  ScanSearch,
  TrendingUp,
  RefreshCw,
  Eye,
  EyeOff,
} from 'lucide-react';

export const PanManager: React.FC = () => {
  const toast = useToast();
  const [allProfiles, setProfiles] = useState<FamilyPanProfile[]>([]);
  const hiddenIds = useHiddenIds();
  const profiles = allProfiles.filter((p) => !hiddenIds.has(p.id));
  const [loading, setLoading] = useState<boolean>(true);
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [loadingSample, setLoadingSample] = useState<boolean>(false);

  // Form inputs
  const [name, setName] = useState<string>('');
  const [relationship, setRelationship] = useState<PanRelationship>('Self');
  const [pan, setPan] = useState<string>('');
  const [broker, setBroker] = useState<string>('Zerodha');
  const [dematId, setDematId] = useState<string>('');
  const [bankUpi, setBankUpi] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);

  // Full PANs fetched on demand when the eye toggle is switched on; dropped when switched off.
  const [revealedPans, setRevealedPans] = useState<Record<string, string>>({});
  const [revealingId, setRevealingId] = useState<string | null>(null);

  const togglePanVisibility = async (id: string) => {
    if (revealedPans[id]) {
      setRevealedPans((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      return;
    }
    setRevealingId(id);
    try {
      const res = await fetch(`/api/pans/${encodeURIComponent(id)}/reveal`, { cache: 'no-store' });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success && json.pan) {
        setRevealedPans((prev) => ({ ...prev, [id]: json.pan }));
      } else {
        toast.error(json?.error || 'Could not show the PAN number.');
      }
    } catch {
      toast.error('Could not show the PAN number.');
    } finally {
      setRevealingId(null);
    }
  };

  const fetchProfiles = async () => {
    try {
      const res = await fetch('/api/pans');
      const json = await res.json();
      if (json.success) {
        setProfiles(json.data || []);
      }
    } catch (e) {
      console.error('Error fetching PAN profiles:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads server data / subscribes to the live stream when mounted; state is set by that external work
    fetchProfiles();
  }, []);

  const handleAddPan = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanPan = pan.trim().toUpperCase();
    if (!isValidPan(cleanPan)) {
      setError('Invalid PAN format. Must be 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F).');
      return;
    }

    setSubmitting(true);
    try {
      await flushPendingDeletes(); // so a PAN that was just removed can be added again
      const res = await fetch('/api/pans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          relationship,
          pan: cleanPan,
          broker,
          dematId: dematId.trim() || undefined,
          bankUpi: bankUpi.trim() || undefined,
        }),
      });

      const json = await res.json();
      if (json.success) {
        toast.success(`Saved ${name.trim()}'s PAN profile.`);
        setIsModalOpen(false);
        setName('');
        setPan('');
        setDematId('');
        setBankUpi('');
        fetchProfiles();
      } else {
        setError(json.error || 'Failed to add PAN profile');
      }
    } catch (err) {
      setError((err as Error).message || 'Error communicating with server');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeletePan = (id: string, profileName: string) => {
    const { undo } = scheduleDelete(id, async () => {
      const res = await fetch(`/api/pans?id=${encodeURIComponent(id)}`, { method: 'DELETE', keepalive: true }).catch(() => null);
      if (!res?.ok) toast.error(`Could not remove ${profileName}'s profile.`);
      return Boolean(res?.ok);
    });
    toast.success(`${profileName}'s PAN profile removed.`, { action: { label: 'Undo', onClick: undo }, durationMs: UNDO_WINDOW_MS });
  };

  const handleLoadSamplePans = async () => {
    setLoadingSample(true);
    // Obvious placeholders: sample data must never look like a real person's PAN or UPI.
    const demoFamily = [
      { name: 'Sample Self', relationship: 'Self' as PanRelationship, pan: 'AAAPA1111A', broker: 'Zerodha', bankUpi: 'sample.self@upi' },
      { name: 'Sample Spouse', relationship: 'Spouse' as PanRelationship, pan: 'BBBPB2222B', broker: 'Groww', bankUpi: 'sample.spouse@upi' },
      { name: 'Sample Parent', relationship: 'Parent' as PanRelationship, pan: 'CCCPC3333C', broker: 'AngelOne', bankUpi: 'sample.parent@upi' },
    ];

    await Promise.allSettled(
      demoFamily.map((p) =>
        fetch('/api/pans', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(p),
        })
      )
    );
    await fetchProfiles();
    setLoadingSample(false);
  };

  return (
    <div className="space-y-6">
      {/* SEBI Compliance Banner */}
      <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-start gap-3 text-xs text-amber-300">
        <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <p className="font-semibold text-amber-200">
            SEBI Single-Bid Rule
          </p>
          <p className="text-amber-300/80">
            Duplicate applications on the same PAN in one IPO are rejected. IPOLENS checks for duplicates automatically.
          </p>
        </div>
      </div>

      {/* Header with Add Button */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 rounded-2xl bg-slate-900/60 border border-white/10">
        <div>
          <h3 className="text-base font-semibold text-white flex items-center gap-2">
            <Users className="w-5 h-5 text-cyan-400" />
            Family PANs
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            Add the PANs you apply with.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => {
              setError(null);
              setIsModalOpen(true);
            }}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold text-xs border border-white/10 transition cursor-pointer"
          >
            <UserPlus className="w-4 h-4" />
            <span>Add Family PAN</span>
          </button>
        </div>
      </div>

      {/* Profiles Grid */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-32 rounded-xl bg-slate-900/40 border border-white/5 animate-pulse" />
          ))}
        </div>
      ) : profiles.length === 0 ? (
        <div className="p-12 text-center rounded-2xl bg-slate-900/40 border border-white/5">
          <Users className="w-10 h-10 text-slate-500 mx-auto mb-3" />
          <h4 className="text-sm font-semibold text-white">No Family PANs Added Yet</h4>
          <div className="flex flex-wrap items-center justify-center gap-3 mt-4">
            <button
              onClick={() => setIsModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-black font-semibold text-xs cursor-pointer transition"
            >
              <UserPlus className="w-4 h-4" />
              <span>Add First Family PAN</span>
            </button>
            {SHOW_SAMPLE_LOADER && (
            <button
              onClick={handleLoadSamplePans}
              disabled={loadingSample}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-purple-500/20 hover:bg-purple-500/30 text-purple-300 font-semibold text-xs border border-purple-500/30 cursor-pointer transition disabled:opacity-50"
            >
              <ScanSearch className="w-4 h-4 text-purple-400" />
              <span>{loadingSample ? 'Loading sample profiles…' : 'Load sample family (dev only)'}</span>
            </button>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {profiles.map((profile) => (
            <div
              key={profile.id}
              className="p-5 rounded-2xl glass-card relative overflow-hidden group"
            >
              <div className="flex items-start justify-between">
                <div>
                  <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-cyan-500/10 text-cyan-300 border border-cyan-500/30">
                    {profile.relationship}
                  </span>
                  <h4 className="text-sm font-semibold text-white mt-2">{profile.name}</h4>
                </div>

                <button
                  onClick={() => handleDeletePan(profile.id, profile.name)}
                  aria-label={`Remove ${profile.name}'s PAN profile`}
                  title="Remove Profile"
                  className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              <div className="mt-4 pt-3 border-t border-white/5 space-y-2 text-xs">
                <div className="flex items-center justify-between font-mono">
                  <span className="text-slate-400">{revealedPans[profile.id] ? 'PAN:' : 'Masked PAN:'}</span>
                  <span className="text-slate-200 font-semibold flex items-center gap-1.5">
                    {revealedPans[profile.id] ?? maskPan(profile.pan)}
                    <button
                      type="button"
                      onClick={() => togglePanVisibility(profile.id)}
                      disabled={revealingId === profile.id}
                      aria-pressed={Boolean(revealedPans[profile.id])}
                      aria-label={revealedPans[profile.id] ? `Hide PAN for ${profile.name}` : `Show PAN for ${profile.name}`}
                      title={revealedPans[profile.id] ? 'Hide PAN' : 'Show PAN'}
                      className="p-1 rounded-md text-slate-400 hover:text-cyan-300 hover:bg-cyan-500/10 transition cursor-pointer disabled:opacity-50 disabled:cursor-wait"
                    >
                      {revealedPans[profile.id] ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Primary Broker:</span>
                  <span className="text-slate-200 font-medium flex items-center gap-1">
                    <Building2 className="w-3 h-3 text-cyan-400" />
                    {profile.broker}
                  </span>
                </div>

                {profile.dematId && (
                  <div className="flex items-center justify-between font-mono text-[11px]">
                    <span className="text-slate-400">Demat / DP ID:</span>
                    <span className="text-slate-300">{profile.dematId}</span>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add PAN Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-labelledby="add-pan-title" className="w-full max-w-md rounded-2xl bg-surface border border-white/10 p-6 shadow-2xl">
            <h3 id="add-pan-title" className="text-base font-semibold text-white mb-1">Add Family PAN Profile</h3>
            <p className="text-xs text-slate-400 mb-4">
              Registered PAN details are validated and masked to ensure compliance and privacy.
            </p>

            {error && (
              <div role="alert" className="p-3 mb-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs">
                {error}
              </div>
            )}

            <form onSubmit={handleAddPan} className="space-y-4 text-xs">
              <div>
                <label htmlFor="pan-name" className="block font-medium text-slate-300 mb-1">Investor Full Name</label>
                <input
                  id="pan-name"
                  type="text"
                  required
                  placeholder="e.g. Ramesh Gowda"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="pan-relationship" className="block font-medium text-slate-300 mb-1">Relationship</label>
                  <select
                    id="pan-relationship"
                    value={relationship}
                    onChange={(e) => setRelationship(e.target.value as PanRelationship)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white focus:outline-none focus:border-cyan-500"
                  >
                    <option value="Self">Self</option>
                    <option value="Spouse">Spouse</option>
                    <option value="Parent">Parent</option>
                    <option value="Child">Child</option>
                    <option value="HUF">HUF</option>
                    <option value="Other">Other</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="pan-broker" className="block font-medium text-slate-300 mb-1">Primary Broker</label>
                  <select
                    id="pan-broker"
                    value={broker}
                    onChange={(e) => setBroker(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white focus:outline-none focus:border-cyan-500"
                  >
                    <option value="Zerodha">Zerodha Kite</option>
                    <option value="Groww">Groww</option>
                    <option value="AngelOne">AngelOne</option>
                    <option value="Upstox">Upstox</option>
                    <option value="5paisa">5paisa</option>
                    <option value="HDFC Sky">HDFC Sky</option>
                    <option value="ICICI Direct">ICICI Direct</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="pan-number" className="block font-medium text-slate-300 mb-1">Permanent Account Number (PAN)</label>
                <input
                  id="pan-number"
                  type="text"
                  required
                  maxLength={10}
                  placeholder="ABCDE1234F"
                  value={pan}
                  onChange={(e) => setPan(e.target.value.toUpperCase())}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white font-mono placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="pan-demat" className="block font-medium text-slate-300 mb-1">Demat Client ID (Optional)</label>
                  <input
                    id="pan-demat"
                    type="text"
                    placeholder="12081600..."
                    value={dematId}
                    onChange={(e) => setDematId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                </div>

                <div>
                  <label htmlFor="pan-upi" className="block font-medium text-slate-300 mb-1">UPI ID for ASBA (Optional)</label>
                  <input
                    id="pan-upi"
                    type="text"
                    placeholder="username@okhdfcbank"
                    value={bankUpi}
                    onChange={(e) => setBankUpi(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-white/5">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-black font-semibold cursor-pointer disabled:opacity-50"
                >
                  {submitting ? 'Saving...' : 'Register Profile'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
