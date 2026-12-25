import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { getClientIp, checkRateLimitDistributed, applyRateLimitHeaders, RateLimitTier } from '@/lib/security/rateLimiter';
import { checkBodySize } from '@/lib/security/bodyLimits';
import { buildPageCsp, generateNonce } from '@/lib/security/csp';
import { isAllowedOrigin, setCorsHeaders, handleCorsPreflight, getRequestHost } from '@/lib/security/cors';
import { REQUEST_ID_HEADER, resolveRequestId } from '@/lib/logger.util';

export async function proxy(request: NextRequest) {
  // Every request gets an id (kept from a well-formed incoming header, e.g. a load balancer's), passed
  // to handlers on the request and returned on the response, so logs and user reports can be matched.
  const requestId = resolveRequestId(request.headers.get(REQUEST_ID_HEADER));
  const response = await handle(request, requestId);
  response.headers.set(REQUEST_ID_HEADER, requestId);
  return response;
}

function forwardWithRequestId(request: NextRequest, requestId: string, extra?: Record<string, string>): Headers {
  const headers = new Headers(request.headers);
  headers.set(REQUEST_ID_HEADER, requestId);
  for (const [k, v] of Object.entries(extra ?? {})) headers.set(k, v);
  return headers;
}

async function handle(request: NextRequest, requestId: string): Promise<NextResponse | Response> {
  const { pathname } = request.nextUrl;
  const origin = request.headers.get('origin');
  const requestHost = getRequestHost(request);
  const clientIp = getClientIp(request);

  // 1. CORS Preflight Handling for API
  if (request.method === 'OPTIONS' && pathname.startsWith('/api/')) {
    return handleCorsPreflight(origin, requestHost);
  }

  // 2. Untrusted Cross-Origin Request Protection
  if (origin && pathname.startsWith('/api/') && !isAllowedOrigin(origin, requestHost)) {
    return new NextResponse(
      JSON.stringify({ success: false, error: 'Cross-origin request blocked by CORS policy' }),
      {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }

  // 2b. Request body size limits (before any handler reads the body)
  const bodyProblem = checkBodySize(pathname, request.method, request.headers);
  if (bodyProblem) {
    return setCorsHeaders(
      new NextResponse(JSON.stringify({ success: false, error: bodyProblem.error }), {
        status: bodyProblem.status,
        headers: { 'Content-Type': 'application/json' },
      }),
      origin,
      requestHost
    );
  }

  // 3. Rate Limiting across API Endpoints
  if (pathname.startsWith('/api/')) {
    let tier: RateLimitTier = 'api';
    if (pathname.startsWith('/api/auth/') && !(request.method === 'GET' && pathname === '/api/auth/me')) {
      tier = 'auth';
    } else if (pathname.startsWith('/api/scraper/')) {
      tier = 'scraper';
    } else if (pathname.startsWith('/api/monitoring/')) {
      tier = 'telemetry';
    } else if (pathname === '/api/ipo-logo') {
      tier = 'assets';
    } else if (request.method === 'GET' && isPublicMarketRead(pathname)) {
      tier = 'marketRead';
    } else if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(request.method)) {
      tier = 'mutating';
    }

    const rateLimit = await checkRateLimitDistributed(clientIp, tier);
    if (!rateLimit.allowed) {
      const resp = new NextResponse(
        JSON.stringify({
          success: false,
          error: `Rate limit exceeded. Please retry in ${rateLimit.resetSeconds} seconds.`,
        }),
        {
          status: 429,
          headers: { 'Content-Type': 'application/json' },
        }
      );
      applyRateLimitHeaders(resp.headers, rateLimit);
      return setCorsHeaders(resp, origin, requestHost);
    }
  }

  // 4. Admin paths: cheap pre-filter only (no session cookie -> sign in). This is NOT
  //    authorization: every admin page/route must call requireAdmin() from
  //    src/lib/security/adminGuard.ts, which validates the session and role (audit L3).
  if (pathname.startsWith('/admin') || pathname.startsWith('/api/admin/')) {
    const sessionToken = request.cookies.get('ipolens_session')?.value;

    if (!sessionToken) {
      if (pathname.startsWith('/api/')) {
        return new NextResponse(
          JSON.stringify({ success: false, error: 'Administrator authorization required' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const signInUrl = new URL('/signin', request.url);
      signInUrl.searchParams.set('redirect', pathname);
      return NextResponse.redirect(signInUrl);
    }
  }

  // 5. /api/scraper/sync enforces admin role or CRON_SECRET itself (constant-time check).

  // 5b. First visit: a new visitor (no session, never been here) starts on the sign-in page, which
  //     also offers "Create account". The marker cookie means they are sent there only once, so
  //     the public pages stay browsable signed out afterwards.
  if (isFirstVisitToApp(request, pathname)) {
    const signInUrl = new URL('/signin', request.url);
    if (pathname !== '/' || request.nextUrl.search) {
      signInUrl.searchParams.set('redirect', pathname + request.nextUrl.search);
    }
    const redirect = NextResponse.redirect(signInUrl);
    redirect.cookies.set(VISITED_COOKIE, '1', {
      path: '/',
      maxAge: 60 * 60 * 24 * 365,
      sameSite: 'lax',
      httpOnly: true,
      secure: request.nextUrl.protocol === 'https:',
    });
    return redirect;
  }

  // 6. Pages: per-request nonce-based CSP (audit M3). Next.js reads the nonce from the
  //    request's CSP header and applies it to its own scripts during rendering.
  if (!pathname.startsWith('/api/')) {
    const csp = buildPageCsp(generateNonce(), process.env.NODE_ENV === 'development');
    const requestHeaders = forwardWithRequestId(request, requestId, { 'Content-Security-Policy': csp });
    const pageResponse = NextResponse.next({ request: { headers: requestHeaders } });
    pageResponse.headers.set('Content-Security-Policy', csp);
    return pageResponse;
  }

  // 7. API: proceed and attach CORS headers (the API CSP comes from next.config.ts)
  const response = NextResponse.next({ request: { headers: forwardWithRequestId(request, requestId) } });
  return setCorsHeaders(response, origin, requestHost);
}

export default proxy;

export const config = {
  matcher: [
    // Always run the proxy (rate limiting, CORS, request IDs) for API routes, including dynamic
    // symbol paths that happen to end in `.ico` (e.g. /api/ipos/FOO.ico, /api/market/charts/FOO.ico).
    '/api/:path*',
    /*
     * Match all non-API request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico, manifest.webmanifest, robots.txt, sitemap.xml
     * - public assets (.svg, .png, .jpg, .ico, etc.)
     */
    '/((?!api/|_next/static|_next/image|favicon.ico|manifest\\.webmanifest|robots\\.txt|sitemap\\.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};

/** Set once a visitor has been shown the sign-in page, so the first-visit redirect happens only once. */
const VISITED_COOKIE = 'ipolens_visited';

/**
 * The app pages a first visit is sent to sign in from (the dashboard, its tabs and settings).
 * Everything else opens directly: sign-in/up, legal and contact pages, static files, and URLs
 * that do not exist, which must still answer 404 rather than a 200 sign-in page.
 * Keep in step with the pages under src/app.
 */
const FIRST_VISIT_APP_PAGES: RegExp[] = [/^\/$/, /^\/settings$/, /^\/live-market$/, /^\/allotment\/[^/]+$/];

/** Search engines and link previews get the real page, not a redirect to sign in. */
const BOT_UA = /bot|crawl|spider|slurp|preview|lighthouse|facebookexternalhit|embedly/i;

/** A browser's first page load (not a client-side navigation or prefetch) from someone with no session who has never been sent to sign in. */
function isFirstVisitToApp(request: NextRequest, pathname: string): boolean {
  if (pathname.startsWith('/api/') || pathname.startsWith('/_next/')) return false;
  if (request.method !== 'GET') return false;
  if (!FIRST_VISIT_APP_PAGES.some((page) => page.test(pathname.replace(/\/+$/, '') || '/'))) return false;
  if (request.cookies.has('ipolens_session') || request.cookies.has(VISITED_COOKIE)) return false;
  if (request.headers.get('rsc') || request.headers.get('next-router-prefetch') || request.headers.get('purpose') === 'prefetch') return false;
  if (BOT_UA.test(request.headers.get('user-agent') ?? '')) return false;
  return true;
}

/** Public, read-only market data the dashboard cards poll (no user data, no paid APIs). */
function isPublicMarketRead(pathname: string): boolean {
  return (
    pathname === '/api/live-market' ||
    (pathname.startsWith('/api/ipos') && !pathname.startsWith('/api/ipos/sync')) ||
    /^\/api\/market\/[^/]+\/(quote|ohlc)$/.test(pathname) ||
    pathname.startsWith('/api/market/charts/')
  );
}
