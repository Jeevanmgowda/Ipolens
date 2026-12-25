import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requestLogger } from '@/lib/logger.util';

const ClientErrorSchema = z.object({
  name: z.string().max(100),
  message: z.string().max(1000),
  stack: z.string().max(4000).optional(),
  /** Path only: query strings can hold personal data. */
  path: z.string().max(200).regex(/^\/[^?#]*$/),
  digest: z.string().max(64).optional(),
});

/** POST: errors from the browser (src/instrumentation-client.ts), logged and tracked like server errors. */
export async function POST(request: Request) {
  const parsed = ClientErrorSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ success: false, error: 'Invalid report.' }, { status: 400 });
  const { path, digest, ...fields } = parsed.data;
  const err = Object.assign(new Error(fields.message), { name: fields.name, stack: fields.stack });
  requestLogger(request, path).error('Browser error', { err, source: 'browser', ...(digest ? { digest } : {}) });
  return new NextResponse(null, { status: 204 });
}
