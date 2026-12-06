'use client';

import { Mail, Smartphone } from 'lucide-react';

export type AuthMethod = 'phone' | 'email';

const METHODS = [
  ['phone', 'Mobile OTP', Smartphone],
  ['email', 'Email', Mail],
] as const;

/** Mobile OTP / email switch on the sign-in and sign-up pages. */
export function AuthMethodTabs({ value, onChange }: { value: AuthMethod; onChange: (next: AuthMethod) => void }) {
  return (
    <div role="tablist" aria-label="Sign-in method" className="grid grid-cols-2 gap-1 rounded-xl border border-white/10 bg-canvas p-1">
      {METHODS.map(([id, label, Icon]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={value === id}
          onClick={() => onChange(id)}
          className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition cursor-pointer ${
            value === id ? 'bg-white/10 text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Icon className="w-3.5 h-3.5" aria-hidden="true" />
          {label}
        </button>
      ))}
    </div>
  );
}
