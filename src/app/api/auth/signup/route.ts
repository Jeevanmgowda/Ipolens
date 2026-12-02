import { NextResponse } from 'next/server';
import { z } from 'zod';
import { registerUserAccount } from '@/services/authStore';
import { createSession } from '@/lib/security/session';
import { sanitizeString } from '@/lib/security/sanitize';
import { publicErrorMessage } from '@/lib/security/apiError';
import { DatabaseUnavailableError } from '@/db';
import type { SignUpCredentials } from '@/types/auth';

const signupPayloadSchema = z.object({
  name: z.string(),
  email: z.string(),
  password: z.string(),
  investorCategory: z.string().optional(),
  primaryPan: z.string().optional(),
  termsAccepted: z.literal(true),
});

export async function POST(request: Request) {
  try {
    const rawBody = await request.json().catch(() => null);
    const parsed = signupPayloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: 'Invalid registration payload.' }, { status: 400 });
    }
    const data = parsed.data;
    const body: SignUpCredentials = {
      name: sanitizeString(data.name),
      email: sanitizeString(data.email),
      password: data.password,
      investorCategory: (data.investorCategory ?? 'Retail') as SignUpCredentials['investorCategory'],
      termsAccepted: data.termsAccepted,
      primaryPan: data.primaryPan?.trim() ? sanitizeString(data.primaryPan).toUpperCase() : undefined,
    };
    const result = await registerUserAccount(body);

    if (!result.valid || !result.user) {
      return NextResponse.json(
        { success: false, error: result.error || 'Registration failed' },
        { status: result.statusCode || 400 }
      );
    }

    let session: { token: string; expiresAt: Date };
    try {
      session = await createSession(result.user.id, false); // 1-day default; 30 days only via sign-in "remember me" (audit L4)
    } catch (sessionErr: unknown) {
      console.error('[API] /api/auth/signup post-commit session error:', sessionErr);
      return NextResponse.json(
        {
          success: false,
          error: 'Account created, but your session could not be started. Please sign in to continue.',
        },
        { status: 503 }
      );
    }
    const { token, expiresAt } = session;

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
