import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { requestLogger } from '@/lib/logger.util';
import { publicErrorMessage } from '@/lib/security/apiError';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { defaultSenders, isWebPushConfigured } from '@/lib/services/notification.service';

export const dynamic = 'force-dynamic';

/** POST: sends a test in-app + Web Push notification to the signed-in user's registered devices. */
export async function POST(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();

  const title = 'IPOLENS test notification';
  const body = 'App and mobile push notifications are working on your account.';
  const url = '/settings#notifications';

  try {
    const db = getDb();
    await db.insert(schema.notificationsTable).values({
      id: `notif_${crypto.randomUUID()}`,
      userId: user.id,
      type: 'TEST_ALERT',
      title,
      message: body,
      metadata: { url },
    });

    const pushConfigured = isWebPushConfigured();
    let pushSent = 0;
    let pushTotal = 0;

    if (pushConfigured) {
      const subs = await db
        .select()
        .from(schema.pushSubscriptionsTable)
        .where(eq(schema.pushSubscriptionsTable.userId, user.id));
      pushTotal = subs.length;

      const payload = JSON.stringify({ title, body, url, tag: 'ipolens-test' });
      for (const s of subs) {
        try {
          await defaultSenders.webPush({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
          pushSent++;
        } catch (err) {
          const code = (err as { statusCode?: number }).statusCode;
          if (code === 404 || code === 410) {
            await db.delete(schema.pushSubscriptionsTable).where(eq(schema.pushSubscriptionsTable.endpoint, s.endpoint));
          } else {
            requestLogger(request, '/api/push/test POST').warn('Push test delivery failed', { err });
          }
        }
      }
    }

    return NextResponse.json({
      success: true,
      data: { inApp: true, pushSent, pushTotal, pushConfigured },
    });
  } catch (err) {
    requestLogger(request, '/api/push/test POST').error('Request failed', { err });
    return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
  }
}
