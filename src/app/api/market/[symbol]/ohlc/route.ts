import { logger } from '@/lib/logger.util';
import { NextResponse } from 'next/server';
import { MarketService } from '@/services/marketService';
import { errorDetail } from '@/lib/security/apiError';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  props: { params: Promise<{ symbol: string }> }
) {
  try {
    const params = await props.params;
    const symbol = params.symbol;
    const { searchParams } = new URL(request.url);
    const timeframe = searchParams.get('timeframe') || '1D';

    if (!symbol) {
      return NextResponse.json({ success: false, error: 'Symbol parameter is required' }, { status: 400 });
    }

    const candles = await MarketService.getOhlc(symbol, timeframe);

    return NextResponse.json({
      success: true,
      symbol: symbol.toUpperCase(),
      timeframe,
      count: candles.length,
      data: candles,
    });
  } catch (error) {
    logger.error('API Error in /api/market/[symbol]/ohlc:', { err: error });
    return NextResponse.json(
      { success: false, error: 'Failed to fetch OHLC candles', ...errorDetail(error) },
      { status: 500 }
    );
  }
}
