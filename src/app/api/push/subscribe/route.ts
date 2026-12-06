import { NextResponse } from 'next/server';
import { requestLogger } from '@/lib/logger.util';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { publicErrorMessage } from '@/lib/security/apiError';
import { isWebPushConfigured } from '@/lib/services/notification.service';

export const dynamic = 'force-dynamic';

/** Browser push endpoints are https URLs on the push service's host. */
const Subscription = z.object({
  endpoint: z
    .string()
    .url()
    .max(2048)
    .refine((u) => u.startsWith('https://'), 'Push endpoint must be https'),
  keys: z.object({ p256dh: z.string().min(10).max(512), auth: z.string().min(4).max(256) }),
});

/** GET: whether push is configured, the public VAPID key, and (when `endpoint` is passed while signed in) whether it is registered for this user. */
export async function GET(request: Request) {
  const configured = isWebPushConfigured();
  const endpoint = new URL(request.url).searchParams.get('endpoint');
  let registered = false;
  if (endpoint) {
    const user = await getAuthenticatedUser(request);
    if (user) {
      const rows = await getDb()
        .select({ id: schema.pushSubscriptionsTable.id })
        .from(schema.pushSubscriptionsTable)
        .where(and(eq(schema.pushSubscriptionsTable.userId, user.id), eq(schema.pushSubscriptionsTable.endpoint, endpoint)));
      registered = rows.length > 0;
    }
  }
  return NextResponse.json({
    success: true,
    configured,
    publicKey: configured ? process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY : null,
    registered,
  });
}

export async function POST(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const parsed = Subscription.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ success: false, error: 'Invalid push subscription.' }, { status: 400 });
  const sub = parsed.data;
  try {
    await getDb()
      .insert(schema.pushSubscriptionsTable)
      .values({ userId: user.id, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth })
      .onConflictDoUpdate({
        target: schema.pushSubscriptionsTable.endpoint,
        set: { userId: user.id, p256dh: sub.keys.p256dh, auth: sub.keys.auth },
      });
    return NextResponse.json({ success: true });
  } catch (err) {
    requestLogger(request, '/api/push/subscribe POST').error('Request failed', { err });
    return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const parsed = z.object({ endpoint: z.string().url().max(2048) }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ success: false, error: 'Invalid request.' }, { status: 400 });
  try {
    await getDb()
      .delete(schema.pushSubscriptionsTable)
      .where(and(eq(schema.pushSubscriptionsTable.endpoint, parsed.data.endpoint), eq(schema.pushSubscriptionsTable.userId, user.id)));
    return NextResponse.json({ success: true });
  } catch (err) {
    requestLogger(request, '/api/push/subscribe DELETE').error('Request failed', { err });
    return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
  }
}
