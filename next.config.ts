import type { NextConfig } from "next";
import path from "path";
import { API_CSP } from "./src/lib/security/csp";


const securityHeaders = [
  {
    key: 'X-DNS-Prefetch-Control',
    value: 'on',
  },
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains; preload',
  },
  {
    key: 'X-Frame-Options',
    value: 'DENY',
  },
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
  {
    key: 'Referrer-Policy',
    value: 'strict-origin-when-cross-origin',
  },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=()',
  },
];

const nextConfig: NextConfig = {
  // Pin the workspace root to this project so a parent folder's lockfile/node_modules
  // (e.g. git worktrees nested inside the repo) is never used for module resolution.
  turbopack: { root: path.resolve(__dirname) },
  outputFileTracingRoot: path.resolve(__dirname),
  poweredByHeader: false,
  reactStrictMode: true,
  experimental: {
    // The proxy buffers request bodies (10 MB by default). Allow the 25 MB DRHP upload plus
    // multipart overhead; per-route limits are enforced in src/lib/security/bodyLimits.ts.
    proxyClientMaxBodySize: '28mb',
  },
  async redirects() {
    return [
      // Old aliases and the duplicate allotment page now point at the canonical routes.
      { source: '/login', destination: '/signin', permanent: true },
      { source: '/register', destination: '/signup', permanent: true },
      { source: '/allotment', destination: '/?tab=allotment', permanent: false },
    ];
  },
  async headers() {
    return [
      {
        // Apply security headers to all routes
        source: '/(.*)',
        headers: securityHeaders,
      },
      {
        // Pages get a per-request nonce CSP from src/proxy.ts (src/lib/security/csp.ts).
        // API responses get a deny-all CSP here.
        source: '/api/:path*',
        headers: [{ key: 'Content-Security-Policy', value: API_CSP }],
      },
      {
        // Files in public/ are served with max-age=0 by default. Their names are not hashed, so let the
        // CDN and browsers reuse them for a day and refresh in the background after that.
        source: '/:file(logo.png|icons/.*)',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }],
      },
    ];
  },
};

export default nextConfig;
