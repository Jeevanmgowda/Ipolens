#!/usr/bin/env node
/**
 * Broken-link check: crawls same-origin pages starting at the home page, collects every
 * internal <a href>, image and icon link, and fails if any returns a 4xx/5xx status.
 *
 * Usage: node scripts/check-links.mjs [baseUrl]   (default http://localhost:3000)
 * Run it against a running server (`npm run build && npm start`, or the dev server).
 */

const base = new URL(process.argv[2] || process.env.LINK_CHECK_BASE_URL || 'http://localhost:3000');
const MAX_PAGES = 60;
const START = ['/', '/manifest.webmanifest', '/robots.txt', '/sitemap.xml', '/does-not-exist-404-check'];

const pagesToVisit = ['/'];
const visitedPages = new Set();
const checked = new Map(); // url -> status
const referrers = new Map(); // url -> first page that linked it

function normalize(raw, from) {
  try {
    const url = new URL(raw, new URL(from, base));
    if (url.origin !== base.origin) return null; // external links are not checked
    if (url.pathname.startsWith('/_next/') && !/\.(png|svg|ico|webp|jpg)$/.test(url.pathname)) return null;
    url.hash = '';
    return url.pathname + url.search;
  } catch {
    return null;
  }
}

function extractLinks(html, from) {
  const out = new Set();
  const re = /<(a|link|img)\b[^>]*?\s(href|src)=["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    const value = m[3];
    if (/^(mailto:|tel:|javascript:|data:|#)/i.test(value)) continue;
    const n = normalize(value.replace(/&amp;/g, '&'), from);
    if (n) out.add(n);
  }
  return out;
}

async function check(path) {
  if (checked.has(path)) return checked.get(path);
  let status = 0;
  try {
    // Crawl as a returning visitor: a brand-new one is sent to /signin once (src/proxy.ts), which
    // would hide the rest of the site and the 404 page from the crawl.
    const res = await fetch(new URL(path, base), {
      redirect: 'follow',
      headers: { 'User-Agent': 'ipolens-link-check', Cookie: 'ipolens_visited=1' },
    });
    status = res.status;
    const type = res.headers.get('content-type') || '';
    if (res.ok && type.includes('text/html') && !path.startsWith('/api/') && visitedPages.size < MAX_PAGES && !visitedPages.has(path)) {
      visitedPages.add(path);
      const html = await res.text();
      for (const link of extractLinks(html, path)) {
        if (!referrers.has(link)) referrers.set(link, path);
        if (!checked.has(link)) pagesToVisit.push(link);
      }
    } else {
      await res.arrayBuffer().catch(() => {});
    }
  } catch (err) {
    status = -1;
    console.error(`  ! ${path}: ${err instanceof Error ? err.message : err}`);
  }
  checked.set(path, status);
  return status;
}

for (const p of START) pagesToVisit.push(p);
while (pagesToVisit.length) {
  const next = pagesToVisit.shift();
  if (!checked.has(next)) await check(next);
}

// The 404 probe must return 404 (the not-found page works); everything else must succeed.
const probe = '/does-not-exist-404-check';
if (checked.get(probe) !== 404) {
  console.error(`Expected 404 for ${probe}, got ${checked.get(probe)}`);
  process.exitCode = 1;
}
checked.delete(probe);
const broken = [...checked].filter(([, status]) => status < 200 || status >= 400);
console.log(`Checked ${checked.size} URLs on ${base.origin} (${visitedPages.size} pages crawled).`);
if (broken.length) {
  console.error('Broken links:');
  for (const [url, status] of broken) console.error(`  ${status}  ${url}  (linked from ${referrers.get(url) || 'start'})`);
  process.exit(1);
}
console.log('No broken links.');
