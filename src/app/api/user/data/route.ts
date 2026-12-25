import { NextResponse } from 'next/server';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { DbRepositoryService } from '@/lib/services/db-repository.service';
import { apiErrorResponse } from '@/lib/security/apiError';

/**
 * DPDP: right of access. Returns the signed-in user's stored data as a JSON download.
 * PANs are returned masked, as stored for display; the encrypted PAN and its hash never leave the server.
 */
export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return unauthorizedResponse();
    const [familyPans, applications, holdings, watchlist, notifications] = await Promise.all([
      DbRepositoryService.getPans(user.id),
      DbRepositoryService.getApplications(undefined, user.id),
      DbRepositoryService.getHoldings(user.id),
      DbRepositoryService.getWatchlist(user.id),
      DbRepositoryService.getNotifications(user.id),
    ]);
    const body = JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        account: { name: user.name, email: user.email, investorCategory: user.investorCategory, createdAt: user.createdAt },
        familyPans,
        applications,
        holdings,
        watchlist,
        notifications,
      },
      null,
      2
    );
    return new NextResponse(body, {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="ipolens-data-${new Date().toISOString().slice(0, 10)}.json"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return apiErrorResponse(err, 'GET /api/user/data', 'Could not export your data.');
  }
}

/**
 * DPDP Compliance: Right to Erasure / Data Purge Endpoint
 * Permanently removes user's stored PANs, bidding applications, and portfolio items.
 */
export async function DELETE(request: Request) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return unauthorizedResponse();
    const userId = user.id;

    await DbRepositoryService.purgeUserData(userId);

    return NextResponse.json({
      success: true,
      message: 'All personal data, PAN profiles, and application ledgers have been purged in compliance with DPDP guidelines.',
    });
  } catch (err) {
    return apiErrorResponse(err, 'DELETE /api/user/data', 'Your data could not be deleted. Nothing was removed; please try again.');
  }
}
