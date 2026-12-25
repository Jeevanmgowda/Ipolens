import { logger } from '@/lib/logger.util';
import { NextResponse } from 'next/server';
import { IpoService } from '@/services/ipoService';
import { sharedCache } from '@/lib/server/sharedCache';
import { errorDetail } from '@/lib/security/apiError';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const q = searchParams.get('q');
    const series = searchParams.get('series');

    const loaded = await IpoService.getIposWithMeta('open');
    let items = loaded.items;

    if (series && series !== 'all') {
      items = items.filter((item) => item.series.toUpperCase() === series.toUpperCase());
    }

    if (q) {
      const query = q.toLowerCase().trim();
      items = items.filter(
        (item) =>
          item.symbol.toLowerCase().includes(query) ||
          item.companyName.toLowerCase().includes(query)
      );
    }

    return NextResponse.json({
      success: true,
      category: 'open',
      count: items.length,
      data: items,
      dataSource: loaded.source,
      ...(loaded.warning ? { dataWarning: loaded.warning } : {}),
      timestamp: new Date().toISOString(),
    }, sharedCache(!loaded.warning));
  } catch (error) {
    logger.error('API Error in /api/ipos/open:', { err: error });
    return NextResponse.json(
      { success: false, error: 'Failed to fetch open IPOs', ...errorDetail(error) },
      { status: 500 }
    );
  }
}
