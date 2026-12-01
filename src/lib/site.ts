/**
 * Site-wide constants for metadata, the footer and legal pages.
 * Contact details are optional and only shown when configured.
 */

export const SITE_NAME = 'IPOLENS';

export const SITE_TAGLINE = 'IPO research and tracking for Indian investors';

export const SITE_DESCRIPTION =
  'Track Indian mainboard and SME IPOs: dates, price bands, subscription, grey-market premium history and listing performance, with family PAN application tracking and registrar allotment links. Research tool only, not investment advice.';

/** Absolute origin used for canonical URLs and OpenGraph images. */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000').replace(/\/+$/, '');

/** Optional public contact details (shown only when set). */
export const CONTACT_EMAIL = (process.env.NEXT_PUBLIC_CONTACT_EMAIL || '').trim();
export const CONTACT_PHONE = (process.env.NEXT_PUBLIC_CONTACT_PHONE || '').trim();

/** Phone number for a tel: link (digits and a leading +). */
export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, '')}`;
}

export const LEGAL_LAST_UPDATED = '30 November 2026';
