import type { Metadata } from 'next';
import { LegalPage, LegalSection } from '@/components/legal/LegalPage';
import { SITE_NAME } from '@/lib/site';

export const metadata: Metadata = {
  title: 'SEBI & Risk Disclaimer',
  description: `Important limits on how to use ${SITE_NAME}'s IPO data, ratings and AI summaries.`,
  alternates: { canonical: '/disclaimer' },
};

export default function DisclaimerPage() {
  return (
    <LegalPage title="SEBI & Risk Disclaimer">
      <LegalSection title="Not registered with SEBI">
        <p>
          {SITE_NAME} is not registered with the Securities and Exchange Board of India (SEBI) as an investment adviser
          or research analyst. Nothing on this site is a recommendation to buy, sell, apply for or hold any security.
        </p>
      </LegalSection>

      <LegalSection title="Automated ratings and AI content">
        <p>
          Scores, ratings, listing-gain estimates, AI-predicted GMP and AI summaries of prospectuses are produced
          automatically from public data and may be incomplete or wrong. AI output can misread documents. They are not
          investment research.
        </p>
      </LegalSection>

      <LegalSection title="Grey-market premium (GMP)">
        <p>
          GMP is an unofficial, unregulated indicator reported by third parties. It is not an exchange price, can change
          quickly and is often a poor guide to listing price. Grey-market trading is not recognised by SEBI or the
          exchanges.
        </p>
      </LegalSection>

      <LegalSection title="Market data">
        <p>
          Prices, subscription figures and IPO details come from third-party sources and may be delayed (stock quotes
          by up to about 15 minutes) or contain errors. Check the exchange, the registrar and the offer document (RHP)
          before deciding.
        </p>
      </LegalSection>

      <LegalSection title="Investment risk">
        <p>
          Investments in securities are subject to market risks. Read all offer-related documents carefully. Past
          listing performance does not guarantee future results. Consider consulting a SEBI-registered investment
          adviser.
        </p>
      </LegalSection>

      <LegalSection title="Allotment">
        <p>
          Allotment is decided by the registrar and exchanges. {SITE_NAME} only links to or checks the registrar&rsquo;s
          published result; the registrar&rsquo;s own website is the authoritative source.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
