import { NextResponse } from 'next/server';
import { registerUserAccount } from '@/services/authStore';
import { createSession } from '@/lib/security/session';
import { sanitizeString } from '@/lib/security/sanitize';
import { publicErrorMessage } from '@/lib/security/apiError';
import { DatabaseUnavailableError } from '@/db';

export async function POST(request: Request) {
  try {
    const rawBody = await request.json().catch(() => null);
    if (!rawBody || typeof rawBody !== 'object') {
      return NextResponse.json({ success: false, error: 'Invalid registration payload.' }, { status: 400 });
    }
    const body = {
      ...rawBody,
      name: typeof rawBody.name === 'string' ? sanitizeString(rawBody.name) : '',
      email: typeof rawBody.email === 'string' ? sanitizeString(rawBody.email) : '',
      password: typeof rawBody.password === 'string' ? rawBody.password : '',
      primaryPan:
        typeof rawBody.primaryPan === 'string' && rawBody.primaryPan.trim()
          ? sanitizeString(rawBody.primaryPan).toUpperCase()
          : undefined,
    };
    const result = await registerUserAccount(body);

    if (!result.valid || !result.user) {
      return NextResponse.json(
        { success: false, error: result.error || 'Registration failed' },
        { status: result.statusCode || 400 }
      );
    }

    const { token, expiresAt } = await createSession(result.user.id, false); // 1-day default; 30 days only via sign-in "remember me" (audit L4)

    const response = NextResponse.json({
      success: true,
      user: result.user,
      message: 'Account created successfully',
    });

    const maxAgeSeconds = Math.floor((expiresAt.getTime() - Date.now()) / 1000);

    response.cookies.set('ipolens_session', token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: maxAgeSeconds,
    });

    return response;
  } catch (err: unknown) {
    if (err instanceof DatabaseUnavailableError) {
      return NextResponse.json(
        { success: false, error: 'Registration service temporarily unavailable. Please try again.' },
        { status: 503 }
      );
    }
    console.error('[API] /api/auth/signup:', err);
    return NextResponse.json(
      { success: false, error: publicErrorMessage(err, 'Internal server error') },
      { status: 500 }
    );
  }
}
