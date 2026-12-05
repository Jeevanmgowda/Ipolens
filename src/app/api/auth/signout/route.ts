import { NextResponse } from 'next/server';
import { extractTokenFromRequest, destroySession, destroyAllSessionsForUser, getAuthenticatedUser } from '@/lib/security/session';

/** Signs out this browser, or every device with `{ "all": true }`. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { all?: unknown } | null;
  if (body?.all === true) {
    const user = await getAuthenticatedUser(request);
    if (user) await destroyAllSessionsForUser(user.id);
  }
  const token = extractTokenFromRequest(request);
  if (token) {
    await destroySession(token);
  }

  const response = NextResponse.json({
    success: true,
    message: 'Signed out successfully',
  });

  response.cookies.delete('ipolens_session');
  response.cookies.delete('ipolens_token');

  return response;
}
