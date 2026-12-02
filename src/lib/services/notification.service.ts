import { and, eq, sql } from 'drizzle-orm';
import { getDb, schema } from '@/db';

/**
 * Allotment notifications over three channels: in-app, Web Push (VAPID) and WhatsApp (Twilio).
 * notification_log (unique on application, channel, outcome) guarantees one message per outcome
 * per channel, and channels run with Promise.allSettled so one failure never blocks another.
 * Ported from the overhaul branch; WhatsApp uses Twilio's REST API directly (no SDK).
 */

export type Channel = 'IN_APP' | 'WEB_PUSH' | 'WHATSAPP';

/**
 * IPO-level notices sent before any result:
 *  - ALLOTMENT_OUT: "results are due today" (allotment date, before the registrar link is seen open)
 *  - ALLOTMENT_LINK_LIVE: "the registrar's allotment link is open" (seen on its list, or the evening fallback)
 */
export type NoticeOutcome = 'ALLOTTED' | 'NOT_ALLOTTED' | 'ALLOTMENT_OUT' | 'ALLOTMENT_LINK_LIVE';

/** FAILED sends are retried by later runs until this many attempts; SKIPPED ones (channel not set up yet) always are. */
export const MAX_SEND_ATTEMPTS = 3;

export interface AllotmentNotice {
  applicationId: string;
  userId: string;
  outcome: NoticeOutcome;
  symbol: string;
  companyName: string;
  /** Empty for an IPO-level "allotment out" alert that is not tied to one application. */
  holderName: string;
  panMasked: string;
  sharesAllotted: number;
  refundAmount: number;
  /** Registrar shown in the alert, with its official allotment page. */
  registrarName?: string;
  registrarUrl?: string;
  /** How many of the user's recorded applications this IPO alert covers. */
  applicationCount?: number;
  /** ALLOTMENT_LINK_LIVE only: when the registrar's list was seen showing the IPO (absent for the evening fallback). */
  linkLiveAt?: Date | null;
}

const istTime = (d: Date) =>
  d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toUpperCase();

const isIpoLevel = (o: NoticeOutcome) => o === 'ALLOTMENT_OUT' || o === 'ALLOTMENT_LINK_LIVE';

const safeHttpsUrl = (u?: string) => (u && /^https:\/\/[^\s]+$/.test(u) ? u : undefined);

/** Adds +91 when a 10-digit Indian mobile number is given without a country code. */
export function formatIndianWhatsApp(phone: string): string | null {
  const digits = phone.replace(/[^\d+]/g, '');
  if (/^\+\d{10,15}$/.test(digits)) return digits;
  const bare = digits.replace(/^\+/, '');
  if (/^[6-9]\d{9}$/.test(bare)) return `+91${bare}`;
  if (/^91[6-9]\d{9}$/.test(bare)) return `+${bare}`;
  if (/^0[6-9]\d{9}$/.test(bare)) return `+91${bare.slice(1)}`;
  return null;
}

export function messageFor(n: AllotmentNotice): { title: string; body: string } {
  if (isIpoLevel(n.outcome)) {
    const registrar = n.registrarName || 'the registrar';
    const where = safeHttpsUrl(n.registrarUrl) ? ` Check on ${registrar}: ${n.registrarUrl}` : n.registrarName ? ` Check on ${n.registrarName}.` : '';
    const apps = n.applicationCount
      ? ` You recorded ${n.applicationCount} application${n.applicationCount === 1 ? '' : 's'}; note each result in IPOLENS.`
      : '';
    if (n.outcome === 'ALLOTMENT_OUT') {
      return {
        title: `Allotment due today: ${n.companyName}`,
        body: `Allotment results for ${n.companyName} are due today. The registrar link is not open yet; we will alert you again when it opens.${where}${apps}`,
      };
    }
    if (n.linkLiveAt) {
      return {
        title: `Allotment link is live: ${n.companyName}`,
        body: `${registrar} opened allotment results for ${n.companyName} (seen at ${istTime(n.linkLiveAt)} IST).${where}${apps}`,
      };
    }
    return {
      title: `Check allotment now: ${n.companyName}`,
      body: `Allotment results for ${n.companyName} should be live on the registrar's site by now.${where}${apps}`,
    };
  }
  if (n.outcome === 'ALLOTTED') {
    return {
      title: `Allotted: ${n.companyName}`,
      body: `${n.holderName} (${n.panMasked}) was allotted ${n.sharesAllotted} shares of ${n.companyName}.${
        n.refundAmount > 0 ? ` Refund of Rs ${n.refundAmount.toLocaleString('en-IN')} will be released.` : ''
      }`,
    };
  }
  return {
    title: `Not allotted: ${n.companyName}`,
    body: `${n.holderName} (${n.panMasked}) did not receive an allotment in ${n.companyName}. Your blocked amount will be released.`,
  };
}

/**
 * Claims the (application, channel, outcome) slot. Returns false if it is already sent or in progress.
 * A slot left SKIPPED (e.g. push was not turned on yet) or FAILED (fewer than MAX_SEND_ATTEMPTS times)
 * is claimed again, so a later run can still deliver it.
 */
async function claim(n: AllotmentNotice, channel: Channel): Promise<boolean> {
  const log = schema.notificationLogTable;
  const rows = await getDb()
    .insert(log)
    .values({ applicationId: n.applicationId, channel, outcome: n.outcome, status: 'PENDING' })
    .onConflictDoUpdate({
      target: [log.applicationId, log.channel, log.outcome],
      set: { status: 'PENDING', attempts: sql`${log.attempts} + 1`, error: null },
      setWhere: sql`${log.status} = 'SKIPPED' or (${log.status} = 'FAILED' and ${log.attempts} < ${MAX_SEND_ATTEMPTS})`,
    })
    .returning({ id: log.id });
  return rows.length > 0;
}

async function finish(n: AllotmentNotice, channel: Channel, status: 'SENT' | 'FAILED' | 'SKIPPED', error?: string) {
  await getDb()
    .update(schema.notificationLogTable)
    .set({ status, error: error?.slice(0, 500) ?? null, sentAt: new Date() })
    .where(
      and(
        eq(schema.notificationLogTable.applicationId, n.applicationId),
        eq(schema.notificationLogTable.channel, channel),
        eq(schema.notificationLogTable.outcome, n.outcome)
      )
    );
}

export interface ChannelSenders {
  webPush: (sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string) => Promise<void>;
  whatsapp: (to: string, body: string, n: AllotmentNotice) => Promise<void>;
}

export function isWebPushConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

export function isWhatsAppConfigured(): boolean {
  return Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_WHATSAPP_FROM);
}

/** Production senders (web-push is lazy-loaded so unconfigured environments never import it). */
export const defaultSenders: ChannelSenders = {
  async webPush(sub, payload) {
    if (!isWebPushConfigured()) throw new Error('Web Push is not configured (VAPID keys).');
    const webpush = (await import('web-push')).default;
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || 'mailto:alerts@ipolens.invalid',
      process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY as string,
      process.env.VAPID_PRIVATE_KEY as string
    );
    await webpush.sendNotification(sub, payload, { TTL: 24 * 3600 });
  },
  async whatsapp(to, body, n) {
    if (!isWhatsAppConfigured()) throw new Error('Twilio WhatsApp is not configured.');
    const sid = process.env.TWILIO_ACCOUNT_SID as string;
    const token = process.env.TWILIO_AUTH_TOKEN as string;
    const fromRaw = process.env.TWILIO_WHATSAPP_FROM as string;
    const from = fromRaw.startsWith('whatsapp:') ? fromRaw : `whatsapp:${fromRaw}`;
    const templateSid =
      n.outcome === 'ALLOTTED'
        ? process.env.TWILIO_TEMPLATE_ALLOTTED_SID
        : n.outcome === 'NOT_ALLOTTED'
          ? process.env.TWILIO_TEMPLATE_NOT_ALLOTTED_SID
          : n.outcome === 'ALLOTMENT_LINK_LIVE'
            ? process.env.TWILIO_TEMPLATE_LINK_LIVE_SID
            : process.env.TWILIO_TEMPLATE_ALLOTMENT_OUT_SID;
    const form = new URLSearchParams({ From: from, To: `whatsapp:${to}` });
    if (templateSid) {
      form.set('ContentSid', templateSid);
      form.set(
        'ContentVariables',
        JSON.stringify(
          isIpoLevel(n.outcome)
            ? { 1: n.companyName, 2: n.registrarName || 'the registrar', 3: safeHttpsUrl(n.registrarUrl) || '' }
            : { 1: n.holderName, 2: n.companyName, 3: String(n.sharesAllotted), 4: n.refundAmount.toLocaleString('en-IN') }
        )
      );
    } else {
      // Free-form text only works inside WhatsApp's 24-hour session window; templates are needed otherwise.
      form.set('Body', body);
    }
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Twilio HTTP ${res.status}: ${detail.slice(0, 200)}`);
    }
  },
};

export async function notifyAllotmentOutcome(
  n: AllotmentNotice,
  senders: ChannelSenders = defaultSenders
): Promise<Record<Channel, 'SENT' | 'FAILED' | 'SKIPPED' | 'DUPLICATE'>> {
  const db = getDb();
  // Injected senders (tests, alternative transports) are trusted to be configured.
  const custom = senders !== defaultSenders;
  const { title, body } = messageFor(n);
  const [user] = await db.select().from(schema.usersTable).where(eq(schema.usersTable.id, n.userId)).limit(1);

  const run = async (channel: Channel, send: () => Promise<'SENT' | 'SKIPPED'>) => {
    if (!(await claim(n, channel))) return 'DUPLICATE' as const;
    try {
      const status = await send();
      await finish(n, channel, status);
      return status;
    } catch (err) {
      await finish(n, channel, 'FAILED', (err as Error).message);
      throw err;
    }
  };

  const ipoLevel = isIpoLevel(n.outcome);
  const url = ipoLevel ? `/allotment/${encodeURIComponent(n.symbol)}` : '/?tab=portfolio';
  const tasks: Array<[Channel, () => Promise<'SENT' | 'SKIPPED' | 'DUPLICATE'>]> = [
    [
      'IN_APP',
      () =>
        run('IN_APP', async () => {
          await db.insert(schema.notificationsTable).values({
            id: `notif_${crypto.randomUUID()}`,
            userId: n.userId,
            // Both IPO-level notices use the ALLOTMENT_OUT type (the bell shows the registrar link); phase tells them apart.
            type: ipoLevel ? 'ALLOTMENT_OUT' : 'ALLOTMENT_RESULT',
            title,
            message: body,
            symbol: n.symbol.toUpperCase(),
            metadata: {
              applicationId: n.applicationId,
              outcome: n.outcome,
              phase: n.outcome === 'ALLOTMENT_LINK_LIVE' ? 'link_live' : n.outcome === 'ALLOTMENT_OUT' ? 'due' : 'result',
              url,
              registrarName: n.registrarName ?? null,
              registrarUrl: safeHttpsUrl(n.registrarUrl) ?? null,
            },
          });
          return 'SENT';
        }),
    ],
    [
      'WEB_PUSH',
      () =>
        run('WEB_PUSH', async () => {
          if (!custom && !isWebPushConfigured()) return 'SKIPPED';
          const subs = await db.select().from(schema.pushSubscriptionsTable).where(eq(schema.pushSubscriptionsTable.userId, n.userId));
          if (!subs.length) return 'SKIPPED';
          const payload = JSON.stringify({ title, body, url, tag: `allotment-${n.applicationId}-${n.outcome}` });
          let delivered = 0;
          for (const s of subs) {
            try {
              await senders.webPush({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
              delivered++;
            } catch (err) {
              const code = (err as { statusCode?: number }).statusCode;
              if (code === 404 || code === 410) {
                // Subscription expired or was revoked by the browser: remove it.
                await db.delete(schema.pushSubscriptionsTable).where(eq(schema.pushSubscriptionsTable.endpoint, s.endpoint));
              } else throw err;
            }
          }
          return delivered ? 'SENT' : 'SKIPPED';
        }),
    ],
    [
      'WHATSAPP',
      () =>
        run('WHATSAPP', async () => {
          if ((!custom && !isWhatsAppConfigured()) || !user?.whatsappOptIn || !user.phone) return 'SKIPPED';
          const to = formatIndianWhatsApp(user.phone);
          if (!to) return 'SKIPPED';
          await senders.whatsapp(to, body, n);
          return 'SENT';
        }),
    ],
  ];

  const settled = await Promise.allSettled(tasks.map(([, t]) => t()));
  const out = {} as Record<Channel, 'SENT' | 'FAILED' | 'SKIPPED' | 'DUPLICATE'>;
  settled.forEach((r, i) => {
    out[tasks[i][0]] = r.status === 'fulfilled' ? r.value : 'FAILED';
  });
  return out;
}
