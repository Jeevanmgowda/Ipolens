import type { MetadataRoute } from 'next';
import { appEnvironment } from '@/lib/monitoring/errorTracker';
import { SITE_URL } from '@/lib/site';

/** Reads the environment per request, so one build can be promoted from staging to production. */
export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  // Staging and preview copies must not compete with the real site in search results.
  if (['staging', 'preview'].includes(appEnvironment())) return { rules: [{ userAgent: '*', disallow: '/' }] };
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/api/'] }],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
