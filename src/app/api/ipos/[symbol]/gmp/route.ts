import { logger } from '@/lib/logger.util';
import { NextResponse } from 'next/server';
import { IpoService } from '@/services/ipoService';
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

    const gmpData = await IpoService.getGmp(symbol);

    if (!gmpData) {
      return NextResponse.json(
        { success: false, error: `GMP data for "${symbol}" is not available.` },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      data: gmpData,
    });
  } catch (error) {
    logger.error('API Error in /api/ipos/[symbol]/gmp:', { err: error });
    return NextResponse.json(
      { success: false, error: 'Failed to fetch GMP quote', ...errorDetail(error) },
      { status: 500 }
    );
  }
}
