import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Navbar } from '@/components/Navbar';
import { AllotmentChecker } from '@/components/allotment/AllotmentChecker';
import { IpoRepository, type IpoRecord } from '@/lib/repositories/ipo.repository';

const SYMBOL_RE = /^[A-Za-z0-9&._-]{1,32}$/;

async function loadIpo(rawSymbol: string): Promise<IpoRecord | null | 'unavailable'> {
  const symbol = decodeURIComponent(rawSymbol).toUpperCase();
  if (!SYMBOL_RE.test(symbol)) return null;
  try {
    return await IpoRepository.getBySymbol(symbol);
  } catch {
    return 'unavailable';
  }
}

export async function generateMetadata({ params }: { params: Promise<{ symbol: string }> }): Promise<Metadata> {
  const { symbol } = await params;
  const ipo = await loadIpo(symbol);
  if (!ipo || ipo === 'unavailable') return { title: 'Allotment check' };
  return {
    title: `${ipo.companyName} allotment status`,
    description: `Check ${ipo.companyName} (${ipo.symbol}) IPO allotment for your own and your family's PANs, with a direct link to the registrar.`,
    alternates: { canonical: `/allotment/${encodeURIComponent(ipo.symbol)}` },
  };
}

export default async function IpoAllotmentPage({ params }: { params: Promise<{ symbol: string }> }) {
  const { symbol } = await params;
  const ipo = await loadIpo(symbol);
  if (!ipo) notFound();

  const resolvedSymbol = ipo === 'unavailable' ? decodeURIComponent(symbol).toUpperCase() : ipo.symbol;

  return (
    <div className="flex min-h-screen flex-col bg-[#060913] text-slate-100">
      <Navbar activeTab="allotment" />
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">
        <nav aria-label="Breadcrumb" className="mb-4 text-xs text-slate-500">
          <Link href="/" className="hover:text-slate-300">
            Home
          </Link>{' '}
          /{' '}
          <Link href="/?tab=allotment" className="hover:text-slate-300">
            Allotment
          </Link>{' '}
          / <span className="text-slate-400">{resolvedSymbol}</span>
        </nav>
        {ipo === 'unavailable' && (
          <p className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            IPO details are temporarily unavailable. You can still use the registrar links below.
          </p>
        )}
        <AllotmentChecker initialSymbol={resolvedSymbol} lockSymbol />
      </main>
    </div>
  );
}
