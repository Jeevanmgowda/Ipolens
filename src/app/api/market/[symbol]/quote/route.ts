import { logger } from '@/lib/logger.util';
import { NextResponse } from 'next/server';
import { MarketService } from '@/services/marketService';
import { MarketDataUnavailableError } from '@/services/marketDataProvider';
import { errorDetail } from '@/lib/security/apiError';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  props: { params: Promise<{ symbol: string }> }
) {
  try {
    const params = await props.params;
    const symbol = params.symbol;

    if (!symbol) {
      return NextResponse.json({ success: false, error: 'Symbol parameter is required' }, { status: 400 });
    }

    const quote = await MarketService.getQuote(symbol);

    return NextResponse.json({
      success: true,
      data: quote,
    });
  } catch (error) {
    if (error instanceof MarketDataUnavailableError) {
      return NextResponse.json({ success: false, error: 'No live market data for this symbol yet.' }, { status: 404 });
    }
    logger.error('API Error in /api/market/[symbol]/quote:', { err: error });
    return NextResponse.json(
      { success: false, error: 'Failed to fetch live market quote', ...errorDetail(error) },
      { status: 500 }
    );
  }
}
