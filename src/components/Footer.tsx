'use client';

import Link from 'next/link';
import Image from 'next/image';
import { Mail, Phone } from 'lucide-react';
import { CONTACT_EMAIL, CONTACT_PHONE, SITE_NAME, telHref } from '@/lib/site';

const LINKS = [
  { href: '/', label: 'IPO Radar' },
  { href: '/live-market', label: 'Live Market' },
  { href: '/terms', label: 'Terms' },
  { href: '/privacy', label: 'Privacy' },
  { href: '/disclaimer', label: 'SEBI & Risk Disclaimer' },
  { href: '/contact', label: 'Contact' },
];

/** Site-wide footer (rendered once from the root layout). */
export function Footer() {
  const year = new Date().getFullYear();

  return (
    <footer className="mt-auto border-t border-white/5 bg-slate-950/80 text-xs text-slate-400">
      <div className="mx-auto flex max-w-7xl flex-col gap-5 px-4 py-6 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <Link href="/" className="flex items-center gap-2 self-start" aria-label={`${SITE_NAME} home`}>
            <Image src="/logo.png" alt={SITE_NAME} width={85} height={24} className="h-6 w-auto object-contain opacity-90" />
          </Link>

          <nav aria-label="Footer" className="flex flex-wrap gap-x-4 gap-y-2">
            {LINKS.map((l) => (
              <Link key={l.href} href={l.href} className="hover:text-white hover:underline underline-offset-4">
                {l.label}
              </Link>
            ))}
          </nav>
        </div>

        {(CONTACT_EMAIL || CONTACT_PHONE) && (
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {CONTACT_EMAIL && (
              <a href={`mailto:${CONTACT_EMAIL}`} className="inline-flex items-center gap-1.5 hover:text-white">
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                {CONTACT_EMAIL}
              </a>
            )}
            {CONTACT_PHONE && (
              <a href={telHref(CONTACT_PHONE)} className="inline-flex items-center gap-1.5 hover:text-white">
                <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                {CONTACT_PHONE}
              </a>
            )}
          </div>
        )}

        <p className="max-w-4xl leading-relaxed text-slate-500">
          {SITE_NAME} is an information and research tool. It is not registered with SEBI as an investment adviser or
          research analyst, and nothing on this site is investment advice. Grey-market premium (GMP) figures are unofficial
          and unregulated. Market data may be delayed. Check the offer document and consult a registered adviser before
          investing.
        </p>

        <p className="text-slate-500">
          © {year} {SITE_NAME}. All rights reserved.
        </p>
      </div>
    </footer>
  );
}
