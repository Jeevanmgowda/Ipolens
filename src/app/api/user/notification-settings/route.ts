import { NextResponse } from 'next/server';
import { requestLogger } from '@/lib/logger.util';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { publicErrorMessage } from '@/lib/security/apiError';
import { formatIndianWhatsApp, isWebPushConfigured, isWhatsAppConfigured } from '@/lib/services/notification.service';

export const dynamic = 'force-dynamic';

const mask = (p: string | null) => (p ? `${p.slice(0, 3)}******${p.slice(-2)}` : null);

/** GET: the user's alert settings (phone masked). */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  try {
    const db = getDb();
    const [row] = await db
      .select({ phone: schema.usersTable.phone, optIn: schema.usersTable.whatsappOptIn })
      .from(schema.usersTable)
      .where(eq(schema.usersTable.id, user.id));
    const subs = await db
      .select({ id: schema.pushSubscriptionsTable.id })
      .from(schema.pushSubscriptionsTable)
      .where(eq(schema.pushSubscriptionsTable.userId, user.id));
    return NextResponse.json({
      success: true,
      data: {
        phoneMasked: mask(row?.phone ?? null),
        whatsappOptIn: row?.optIn ?? false,
        pushDevices: subs.length,
        whatsappConfigured: isWhatsAppConfigured(),
        pushConfigured: isWebPushConfigured(),
        accountInDatabase: Boolean(row),
      },
    });
  } catch (err) {
    requestLogger(request, 'notification-settings GET').error('Request failed', { err });
    return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
  }
}

const Body = z.object({ phone: z.string().trim().max(20).optional(), whatsappOptIn: z.boolean() });

/** PUT: save the WhatsApp number and opt-in. */
export async function PUT(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ success: false, error: 'Invalid request.' }, { status: 400 });
  const body = parsed.data;
  try {
    const db = getDb();
    let phone: string | undefined;
    if (body.phone) {
      const formatted = formatIndianWhatsApp(body.phone);
      if (!formatted) {
        return NextResponse.json({ success: false, error: 'Enter a valid mobile number (10 digits, or with country code).' }, { status: 400 });
      }
      phone = formatted;
    }
    const [row] = await db.select({ phone: schema.usersTable.phone }).from(schema.usersTable).where(eq(schema.usersTable.id, user.id));
    if (!row) {
      return NextResponse.json(
        { success: false, error: 'Alert settings are not available for this account yet.' },
        { status: 409 }
      );
    }
    if (body.whatsappOptIn && !phone && !row.phone) {
      return NextResponse.json({ success: false, error: 'Add a mobile number to enable WhatsApp alerts.' }, { status: 400 });
    }
    await db
      .update(schema.usersTable)
      .set({ ...(phone ? { phone } : {}), whatsappOptIn: body.whatsappOptIn, updatedAt: new Date() })
      .where(eq(schema.usersTable.id, user.id));
    return NextResponse.json({ success: true, data: { phoneMasked: mask(phone ?? row.phone ?? null), whatsappOptIn: body.whatsappOptIn } });
  } catch (err) {
    requestLogger(request, 'notification-settings PUT').error('Request failed', { err });
    return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
  }
}
