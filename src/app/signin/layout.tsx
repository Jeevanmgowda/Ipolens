import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Sign in',
  description: 'Sign in to track your IPO applications, family PAN profiles and watchlist.',
  alternates: { canonical: '/signin' },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
