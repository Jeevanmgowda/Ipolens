import { and, desc, eq } from 'drizzle-orm';
import { getDb, schema } from '@/db';

/** The user's recorded applications (optionally for one IPO), straight from Postgres. */
export async function listUserApplications(userId: string, symbol?: string) {
  const t = schema.ipoApplicationsTable;
  const rows = await getDb()
    .select()
    .from(t)
    .where(symbol ? and(eq(t.userId, userId), eq(t.ipoSymbol, symbol.toUpperCase())) : eq(t.userId, userId))
    .orderBy(desc(t.appliedAt));
  return rows.map((r) => ({ ...r, blockedAmount: Number(r.blockedAmount), bidPrice: Number(r.bidPrice) }));
}
