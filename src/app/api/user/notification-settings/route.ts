import { NextResponse } from 'next/server';
import { requestLogger } from '@/lib/logger.util';
import { eq } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { publicErrorMessage } from '@/lib/security/apiError';
import { isWebPushConfigured } from '@/lib/services/notification.service';

export const dynamic = 'force-dynamic';

/** GET: the user's alert settings (browser push). */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  try {
    const db = getDb();
    const [row] = await db
      .select({ id: schema.usersTable.id })
      .from(schema.usersTable)
      .where(eq(schema.usersTable.id, user.id));
    const subs = await db
      .select({ id: schema.pushSubscriptionsTable.id })
      .from(schema.pushSubscriptionsTable)
      .where(eq(schema.pushSubscriptionsTable.userId, user.id));
    return NextResponse.json({
      success: true,
      data: {
        pushDevices: subs.length,
        pushConfigured: isWebPushConfigured(),
        accountInDatabase: Boolean(row),
      },
    });
  } catch (err) {
    requestLogger(request, 'notification-settings GET').error('Request failed', { err });
    return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
  }
}
