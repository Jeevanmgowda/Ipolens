'use client';

import { useState } from 'react';
import { Check, Moon, Sun } from 'lucide-react';
import {
  ACCENTS,
  ACCENT_SWATCHES,
  DEFAULT_ACCENT,
  DEFAULT_MODE,
  applyThemePreference,
  type Accent,
  type ThemeMode,
} from '@/lib/theme';

const MODES: Array<{ id: ThemeMode; label: string; Icon: typeof Sun }> = [
  { id: 'dark', label: 'Dark', Icon: Moon },
  { id: 'light', label: 'Light', Icon: Sun },
];

interface Props {
  initialMode: ThemeMode;
  initialAccent: Accent;
}

/** Colour mode and accent pickers. Each change applies immediately and is saved in a cookie. */
export function AppearanceSettings({ initialMode, initialAccent }: Props) {
  const [mode, setMode] = useState(initialMode);
  const [accent, setAccent] = useState(initialAccent);

  const update = (nextMode: ThemeMode, nextAccent: Accent) => {
    setMode(nextMode);
    setAccent(nextAccent);
    applyThemePreference(nextMode, nextAccent);
  };

  const isDefault = mode === DEFAULT_MODE && accent === DEFAULT_ACCENT;

  return (
    <section id="appearance" aria-labelledby="appearance-heading" className="scroll-mt-24 rounded-xl border border-white/10 bg-surface">
      <h2 id="appearance-heading" className="border-b border-white/10 px-5 py-3.5 text-sm font-semibold text-white">
        Appearance
      </h2>
      <div className="px-5 pb-5">

      <fieldset className="mt-5">
        <legend className="text-sm font-medium text-slate-200">Mode</legend>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:max-w-xs">
          {MODES.map(({ id, label, Icon }) => {
            const selected = mode === id;
            return (
              <label
                key={id}
                className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-sm transition has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-cyan-400 ${
                  selected ? 'border-cyan-400 bg-cyan-500/10 text-white' : 'border-white/10 text-slate-300 hover:bg-white/5'
                }`}
              >
                <input
                  type="radio"
                  name="mode"
                  value={id}
                  checked={selected}
                  onChange={() => update(id, accent)}
                  className="sr-only"
                />
                <Icon className="h-4 w-4" aria-hidden="true" />
                {label}
              </label>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="mt-6">
        <legend className="text-sm font-medium text-slate-200">Accent colour</legend>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {ACCENTS.map((id) => {
            const { label, color } = ACCENT_SWATCHES[id];
            const selected = accent === id;
            return (
              <label
                key={id}
                className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm transition has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-cyan-400 ${
                  selected ? 'border-cyan-400 text-white' : 'border-white/10 text-slate-300 hover:bg-white/5'
                }`}
              >
                <input
                  type="radio"
                  name="accent"
                  value={id}
                  checked={selected}
                  onChange={() => update(mode, id)}
                  className="sr-only"
                />
                <span
                  aria-hidden="true"
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                  style={{ backgroundColor: color }}
                >
                  {selected && <Check className="h-3 w-3 text-black" />}
                </span>
                {label}
              </label>
            );
          })}
        </div>
      </fieldset>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => update(DEFAULT_MODE, DEFAULT_ACCENT)}
          disabled={isDefault}
          className="rounded-lg border border-white/10 px-3 py-1.5 text-sm text-slate-300 transition hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Reset to default
        </button>
      </div>
      </div>
    </section>
  );
}
