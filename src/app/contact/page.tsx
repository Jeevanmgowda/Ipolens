import type { Metadata } from 'next';
import { Mail, Phone } from 'lucide-react';
import { LegalPage, LegalSection } from '@/components/legal/LegalPage';
import { CONTACT_EMAIL, CONTACT_PHONE, SITE_NAME, telHref } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Contact',
  description: `How to reach ${SITE_NAME} for support, data requests and grievances.`,
  alternates: { canonical: '/contact' },
};

export default function ContactPage() {
  const hasContact = Boolean(CONTACT_EMAIL || CONTACT_PHONE);

  return (
    <LegalPage title="Contact" draft={false}>
      <LegalSection title="Support, data requests and grievances">
        {hasContact ? (
          <ul className="space-y-2">
            {CONTACT_EMAIL && (
              <li>
                <a href={`mailto:${CONTACT_EMAIL}`} className="inline-flex items-center gap-2 text-cyan-300 underline underline-offset-2">
                  <Mail className="h-4 w-4" aria-hidden="true" />
                  {CONTACT_EMAIL}
                </a>
              </li>
            )}
            {CONTACT_PHONE && (
              <li>
                <a href={telHref(CONTACT_PHONE)} className="inline-flex items-center gap-2 text-cyan-300 underline underline-offset-2">
                  <Phone className="h-4 w-4" aria-hidden="true" />
                  {CONTACT_PHONE}
                </a>
              </li>
            )}
          </ul>
        ) : (
          <p>
            Contact details will be published here soon. Until then you can delete your stored data yourself from the
            account menu (top right, after signing in).
          </p>
        )}
        <p className="text-slate-400">
          For data requests (access, correction or erasure) please write from the email address on your account so we
          can verify it is you. We never ask for your password or full PAN by email or phone.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
