import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/site';

const ROUTES: Array<{ path: string; changeFrequency: MetadataRoute.Sitemap[number]['changeFrequency']; priority: number }> = [
  { path: '/', changeFrequency: 'hourly', priority: 1 },
  { path: '/live-market', changeFrequency: 'hourly', priority: 0.9 },
  { path: '/signup', changeFrequency: 'monthly', priority: 0.5 },
  { path: '/signin', changeFrequency: 'monthly', priority: 0.4 },
  { path: '/disclaimer', changeFrequency: 'yearly', priority: 0.3 },
  { path: '/terms', changeFrequency: 'yearly', priority: 0.3 },
  { path: '/privacy', changeFrequency: 'yearly', priority: 0.3 },
  { path: '/contact', changeFrequency: 'yearly', priority: 0.3 },
];

export default function sitemap(): MetadataRoute.Sitemap {
  return ROUTES.map((r) => ({
    url: `${SITE_URL}${r.path}`,
    changeFrequency: r.changeFrequency,
    priority: r.priority,
  }));
}
