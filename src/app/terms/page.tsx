import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage, LegalSection } from '@/components/legal/LegalPage';
import { SITE_NAME } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Terms of Use',
  description: `The terms that apply when you use ${SITE_NAME}.`,
  alternates: { canonical: '/terms' },
};

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of Use"
      intro={
        <p>
          These terms apply when you use {SITE_NAME} (the &ldquo;service&rdquo;). By creating an account or using the
          service you agree to them. If you do not agree, please do not use the service.
        </p>
      }
    >
      <LegalSection title="1. What the service is">
        <p>
          {SITE_NAME} collects publicly available information about Indian IPOs (dates, price bands, subscription
          figures, grey-market premium reports and listing prices) and provides tools to organise your own and your
          family&rsquo;s IPO applications, check allotment through registrar websites, and read prospectus summaries.
        </p>
        <p>
          The service does not place bids, move money, connect to your broker or demat account, or act on your behalf
          with any exchange, registrar or bank.
        </p>
      </LegalSection>

      <LegalSection title="2. Not investment advice">
        <p>
          {SITE_NAME} is not registered with SEBI as an investment adviser or research analyst. Ratings, scores,
          AI-generated summaries, predictions and any &ldquo;subscribe&rdquo; or &ldquo;avoid&rdquo; labels are
          automated, for information only, and may be wrong. Read the{' '}
          <Link href="/disclaimer" className="text-cyan-300 underline underline-offset-2">
            SEBI and risk disclaimer
          </Link>
          .
        </p>
      </LegalSection>

      <LegalSection title="3. Data accuracy">
        <p>
          Data comes from third-party sources such as exchange websites, registrars and market-data providers. It may be
          delayed, incomplete or wrong. Grey-market premium figures are unofficial. Always check the offer document, the
          exchange and the registrar before acting.
        </p>
      </LegalSection>

      <LegalSection title="4. Your account">
        <ul className="list-disc space-y-1 pl-5">
          <li>Give accurate information and keep your password private.</li>
          <li>
            Only add PANs and details of people who have agreed to it. You are responsible for having their consent.
          </li>
          <li>Do not attempt to access other users&rsquo; data, overload the service or scrape it.</li>
          <li>You can delete your stored data at any time from your account, as described in the Privacy Policy.</li>
        </ul>
      </LegalSection>

      <LegalSection title="5. Acceptable use">
        <p>
          Do not use the service for anything unlawful, to submit false information to a registrar, or to check
          allotment for PANs that are not yours or your family&rsquo;s. We may suspend accounts that misuse the
          service.
        </p>
      </LegalSection>

      <LegalSection title="6. Availability and changes">
        <p>
          The service is provided &ldquo;as is&rdquo; and may change, pause or stop. We may update these terms; the date
          above shows the latest version.
        </p>
      </LegalSection>

      <LegalSection title="7. Liability">
        <p>
          To the extent the law allows, {SITE_NAME} is not liable for investment losses or decisions made using the
          service or its data.
        </p>
      </LegalSection>

      <LegalSection title="8. Governing law">
        <p>These terms are governed by the laws of India.</p>
      </LegalSection>

      <LegalSection title="9. Contact">
        <p>
          Questions about these terms:{' '}
          <Link href="/contact" className="text-cyan-300 underline underline-offset-2">
            contact us
          </Link>
          .
        </p>
      </LegalSection>
    </LegalPage>
  );
}
