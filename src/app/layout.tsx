import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import { cookies } from 'next/headers';
import './globals.css';
import { AuthProvider } from '@/context/AuthContext';
import { ToastProvider } from '@/components/ui/Toast';
import { Footer } from '@/components/Footer';
import { SITE_DESCRIPTION, SITE_NAME, SITE_TAGLINE, SITE_URL } from '@/lib/site';
import { ACCENT_COOKIE, MODE_COOKIE, MODE_THEME_COLOR, parseAccent, parseMode } from '@/lib/theme';
import { MOTION_COOKIE } from '@/lib/client/preferences';
import { APP_LOCK_COOKIE } from '@/lib/client/appLock';
import { AppLockProvider } from '@/context/AppLockContext';

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: `${SITE_NAME} — ${SITE_TAGLINE}`,
    template: `%s | ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  // "Add to Home Screen" on iPhone opens the site full screen like an app (Android uses app/manifest.ts).
  appleWebApp: { capable: true, title: SITE_NAME, statusBarStyle: 'default' },
  alternates: { canonical: '/' },
  openGraph: {
    type: 'website',
    siteName: SITE_NAME,
    title: `${SITE_NAME} — ${SITE_TAGLINE}`,
    description: SITE_DESCRIPTION,
    url: '/',
    locale: 'en_IN',
  },
  twitter: {
    card: 'summary_large_image',
    title: `${SITE_NAME} — ${SITE_TAGLINE}`,
    description: SITE_DESCRIPTION,
  },
  // Icons come from the file conventions: app/favicon.ico, app/icon.png, app/apple-icon.png.
};

async function readTheme() {
  const store = await cookies();
  return {
    mode: parseMode(store.get(MODE_COOKIE)?.value),
    accent: parseAccent(store.get(ACCENT_COOKIE)?.value),
  };
}

export async function generateViewport(): Promise<Viewport> {
  const { mode } = await readTheme();
  return {
    themeColor: MODE_THEME_COLOR[mode],
    colorScheme: mode,
    width: 'device-width',
    initialScale: 1,
  };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Render per request so Next.js can apply the CSP nonce from src/proxy.ts
  // (static pages cannot carry a per-request nonce).
  await connection();
  // Theme comes from a cookie so the first paint already uses the saved choice.
  const { mode, accent } = await readTheme();
  const cookieStore = await cookies();
  const reduceMotion = cookieStore.get(MOTION_COOKIE)?.value === 'reduce';
  // App lock is set up on this device: cover the page until the PIN is checked on the client.
  const appLockOn = cookieStore.get(APP_LOCK_COOKIE)?.value === '1';
  return (
    <html
      lang="en-IN"
      data-mode={mode}
      data-accent={accent}
      data-motion={reduceMotion ? 'reduce' : undefined}
      className="h-full antialiased"
      style={{ colorScheme: mode }}
    >
      <body className="min-h-full flex flex-col bg-canvas text-slate-100 font-sans overflow-x-hidden">
        <AuthProvider>
          <ToastProvider>
            <AppLockProvider initialLocked={appLockOn}>
              <div className="flex flex-1 flex-col">{children}</div>
              <Footer />
            </AppLockProvider>
          </ToastProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
