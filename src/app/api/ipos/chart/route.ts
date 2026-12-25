import { logger } from '@/lib/logger.util';
import { isMockMarketDataEnabled } from '@/lib/mockMode';
import { NextResponse } from 'next/server';
import { fetchIpoLiveChart } from '@/services/listedIpoService';
import { getIpoChart } from '@/lib/market/ipoMarketData';
import { errorDetail } from '@/lib/security/apiError';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const symbol = searchParams.get('symbol');
    const range = searchParams.get('range') || '1mo';

    if (!symbol) {
      return NextResponse.json(
        { success: false, error: 'Symbol query parameter is required' },
        { status: 400 }
      );
    }

    const mock = isMockMarketDataEnabled();
    const chartData = mock ? await fetchIpoLiveChart(symbol, range) : await getIpoChart(symbol, range);

    if (!chartData) {
      return NextResponse.json(
        { success: false, error: `Live chart for symbol "${symbol}" is unavailable.` },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      data: chartData,
      source: chartData && 'source' in chartData ? `${chartData.source} (${chartData.ticker}, delayed up to 15 min)` : 'Demo data',
    });
  } catch (error) {
    logger.error('API Error in /api/ipos/chart:', { err: error });
    return NextResponse.json(
      { success: false, error: 'Failed to fetch IPO live chart data', ...errorDetail(error) },
      { status: 500 }
    );
  }
}
