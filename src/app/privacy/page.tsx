import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage, LegalSection } from '@/components/legal/LegalPage';
import { SITE_NAME } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description: `What personal data ${SITE_NAME} stores, why, and how to delete it.`,
  alternates: { canonical: '/privacy' },
};

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      intro={
        <p>
          This policy explains what personal data {SITE_NAME} handles, why, and the choices you have, including under
          India&rsquo;s Digital Personal Data Protection Act, 2023.
        </p>
      }
    >
      <LegalSection title="1. Data we store">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong>Account:</strong> name, email, investor category, a salted password hash (never the password
            itself) and, if you sign in with Google, your Google profile name and picture.
          </li>
          <li>
            <strong>Your PAN (optional):</strong> stored masked (for example ABCDE****F) with a keyed hash used only to
            check that a PAN belongs to you.
          </li>
          <li>
            <strong>Family PAN profiles you add:</strong> name, relationship, broker, optional demat ID and UPI ID, and
            the PAN encrypted with AES-256-GCM. Only the masked PAN is shown back to you.
          </li>
          <li>
            <strong>Your activity in the app:</strong> IPO applications you record, imported portfolio holdings,
            watchlist and notifications.
          </li>
          <li>
            <strong>Documents you upload or paste</strong> for prospectus analysis, kept in a private space for your
            account.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="2. Cookies">
        <p>
          We use only cookies needed for the service: a sign-in session cookie (HttpOnly, not readable by scripts) and
          short-lived security cookies for Google and Upstox sign-in. We do not use advertising or analytics cookies.
        </p>
      </LegalSection>

      <LegalSection title="3. Why we use it">
        <p>
          To run your account, show your own data back to you, check allotment for PANs you have saved, and keep the
          service secure (for example rate limiting and preventing account takeover). We do not sell personal data.
        </p>
      </LegalSection>

      <LegalSection title="4. Services that process data for us">
        <ul className="list-disc space-y-1 pl-5">
          <li>Supabase (database hosting) and our hosting provider.</li>
          <li>Upstash (rate-limiting and cache data).</li>
          <li>Google (sign-in, if you choose it; and Gemini, for analysing prospectus text you submit).</li>
          <li>
            Registrar websites, when you check allotment: the PAN you check is sent to that IPO&rsquo;s registrar. If you turn on
            &ldquo;Check my saved PANs automatically&rdquo; (off by default), then once an IPO&rsquo;s allotment results are out,
            IPOLENS also checks each PAN you saved in Family PANs with that IPO&rsquo;s registrar, so your results appear
            without you looking them up. Turning it off, or deleting a PAN profile, stops this.
          </li>
        </ul>
        <p>
          Public market data (exchanges, registrars, InvestorGain, Yahoo Finance and logo providers) is fetched without
          sending your personal data.
        </p>
      </LegalSection>

      <LegalSection title="5. How long we keep it">
        <p>
          Until you delete it or close your account. Sign-in sessions expire after one day (or 30 days if you choose
          &ldquo;remember me&rdquo;) and after 24 hours without activity.
        </p>
      </LegalSection>

      <LegalSection title="6. Your rights">
        <p>
          You can view your data in the app and delete your PAN profiles, applications, holdings, watchlist and
          notifications at any time using the data-deletion option in your account. You may also ask us to correct or
          erase your data, or raise a grievance, through the{' '}
          <Link href="/contact" className="text-cyan-300 underline underline-offset-2">
            contact page
          </Link>
          .
        </p>
      </LegalSection>

      <LegalSection title="7. Security">
        <p>
          Data is encrypted in transit (HTTPS) and PANs are encrypted or hashed at rest. Access to each user&rsquo;s data
          is limited to that user. No system is perfectly secure; tell us at once if you suspect a problem.
        </p>
      </LegalSection>

      <LegalSection title="8. Children">
        <p>The service is not intended for people under 18.</p>
      </LegalSection>
    </LegalPage>
  );
}
