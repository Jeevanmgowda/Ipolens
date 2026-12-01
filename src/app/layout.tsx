import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import './globals.css';
import { AuthProvider } from '@/context/AuthContext';
import { ToastProvider } from '@/components/ui/Toast';
import { Footer } from '@/components/Footer';
import { SITE_DESCRIPTION, SITE_NAME, SITE_TAGLINE, SITE_URL } from '@/lib/site';

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: `${SITE_NAME} — ${SITE_TAGLINE}`,
    template: `%s | ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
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

export const viewport: Viewport = {
  themeColor: '#060913',
  colorScheme: 'dark',
  width: 'device-width',
  initialScale: 1,
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Render per request so Next.js can apply the CSP nonce from src/proxy.ts
  // (static pages cannot carry a per-request nonce).
  await connection();
  return (
    <html lang="en-IN" className="dark h-full antialiased">
      <body className="min-h-full flex flex-col bg-[#060913] text-slate-100 font-sans overflow-x-hidden">
        <AuthProvider>
          <ToastProvider>
            <div className="flex flex-1 flex-col">{children}</div>
            <Footer />
          </ToastProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
