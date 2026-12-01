import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Live market',
  description: 'Open, upcoming, closed and recently listed Indian IPOs with subscription, GMP history and listing prices.',
  alternates: { canonical: '/live-market' },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
