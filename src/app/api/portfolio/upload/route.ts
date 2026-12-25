import { logger } from '@/lib/logger.util';
import { NextResponse } from 'next/server';
import { parseBrokerCsv } from '@/services/brokerParser';
import { DbRepositoryService } from '@/lib/services/db-repository.service';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { publicErrorMessage } from '@/lib/security/apiError';
import { applyRateLimitHeaders, checkRateLimitDistributed } from '@/lib/security/rateLimiter';

/** Matches the proxy's body limit for this route (src/lib/security/bodyLimits.ts). */
const MAX_CSV_BYTES = 2 * 1024 * 1024;

export async function POST(request: Request) {
  try {
    const authUser = await getAuthenticatedUser(request);
    if (!authUser) return unauthorizedResponse();
    const userId = authUser.id;

    const limit = await checkRateLimitDistributed(`portfolio-upload:${userId}`, 'mutating');
    if (!limit.allowed) {
      const res = NextResponse.json(
        { success: false, error: `Too many uploads. Try again in ${limit.resetSeconds}s.` },
        { status: 429 }
      );
      applyRateLimitHeaders(res.headers, limit);
      return res;
    }

    const contentType = request.headers.get('content-type') || '';
    let csvText = '';
    let fileName = 'holdings.csv';
    let replace = false;

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const file = formData.get('file');
      if (!(file instanceof File)) {
        return NextResponse.json({ success: false, error: 'No file uploaded' }, { status: 400 });
      }
      if (file.size > MAX_CSV_BYTES) {
        return NextResponse.json({ success: false, error: 'CSV file is larger than 2 MB.' }, { status: 413 });
      }
      fileName = file.name;
      csvText = await file.text();
      replace = formData.get('replace') === 'true';
    } else {
      const body = await request.json().catch(() => null);
      csvText = typeof body?.csvContent === 'string' ? body.csvContent : '';
      fileName = typeof body?.fileName === 'string' ? body.fileName : 'holdings.csv';
      replace = body?.replace === true;
    }

    fileName = fileName.replace(/[^\w.\- ()]/g, '_').slice(0, 120) || 'holdings.csv';

    if (!csvText.trim()) {
      return NextResponse.json({ success: false, error: 'CSV content is empty' }, { status: 400 });
    }
    if (csvText.length > MAX_CSV_BYTES) {
      return NextResponse.json({ success: false, error: 'CSV file is larger than 2 MB.' }, { status: 413 });
    }

    const importResult = parseBrokerCsv(csvText, fileName);

    if (importResult.validHoldingsImported === 0) {
      const firstReason = importResult.errors[0]?.reason;
      return NextResponse.json(
        {
          success: false,
          data: importResult,
          totalHoldingsCount: await DbRepositoryService.countHoldings(userId),
          error: firstReason
            ? `No holdings could be imported. ${importResult.rejectedRowsCount} row(s) rejected, e.g. row ${importResult.errors[0].rowNumber}: ${firstReason}`
            : 'No holdings found. Check that the file has quantity and symbol / ISIN columns.',
        },
        { status: 422 }
      );
    }

    await DbRepositoryService.saveHoldings(importResult.importedHoldings, userId, { replace });
    const totalHoldingsCount = await DbRepositoryService.countHoldings(userId);

    const merged = importResult.mergedRowsCount ? `, merged ${importResult.mergedRowsCount} split lots` : '';
    return NextResponse.json({
      success: true,
      data: importResult,
      totalHoldingsCount,
      message: `Parsed ${importResult.totalRowsProcessed} rows from ${importResult.brokerDetected.toUpperCase()} export. Imported ${importResult.validHoldingsImported} holdings, skipped ${importResult.duplicateRowsSkipped} duplicates${merged}.`,
    });
  } catch (err) {
    logger.error('Error in /api/portfolio/upload:', { err });
    return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
  }
}
