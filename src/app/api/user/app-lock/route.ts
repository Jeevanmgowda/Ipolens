import { NextResponse } from 'next/server';
import { getAuthenticatedUser, isFreshSession, unauthorizedResponse } from '@/lib/security/session';
import { appLockErrorResponse, requireCurrentPin } from '@/lib/security/appLockApi';
import { isValidAutoLockSeconds, newPinProblem } from '@/lib/appLockRules';
import {
  getAppLockStatus,
  removeAppLock,
  setAppLockAutoLock,
  setAppLockPin,
} from '@/services/appLockStore';

export const dynamic = 'force-dynamic';

/**
 * The account's app lock (one PIN for every device the user signs in on).
 *
 * Changing or removing an existing PIN needs the current PIN, except right after a fresh
 * password or Google sign-in (that is how a forgotten PIN is reset).
 */

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

/** GET: whether the lock is on, its PIN length and auto-lock time. */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  try {
    const status = await getAppLockStatus(user.id);
    const canResetWithoutPin = status.enabled && (await isFreshSession(request));
    return NextResponse.json({ success: true, data: { ...status, canResetWithoutPin } });
  } catch (err) {
    return appLockErrorResponse(request, err, 'app-lock GET');
  }
}

/** PUT { pin, currentPin?, autoLockSeconds? }: turn the lock on, or change the PIN. */
export async function PUT(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  try {
    const body = await readBody(request);
    const problem = newPinProblem(body.pin);
    if (problem) return NextResponse.json({ success: false, error: problem }, { status: 400 });
    if (body.autoLockSeconds !== undefined && !isValidAutoLockSeconds(body.autoLockSeconds)) {
      return NextResponse.json({ success: false, error: 'Choose one of the listed auto-lock times.' }, { status: 400 });
    }
    const current = await getAppLockStatus(user.id);
    if (current.enabled && !(await isFreshSession(request))) {
      const denied = await requireCurrentPin(request, user.id, body.currentPin);
      if (denied) return denied;
    }
    const status = await setAppLockPin(user.id, body.pin as string, body.autoLockSeconds as number | undefined);
    return NextResponse.json({ success: true, data: status });
  } catch (err) {
    return appLockErrorResponse(request, err, 'app-lock PUT');
  }
}

/** PATCH { autoLockSeconds }: change how soon the app locks in the background. */
export async function PATCH(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  try {
    const body = await readBody(request);
    if (!isValidAutoLockSeconds(body.autoLockSeconds)) {
      return NextResponse.json({ success: false, error: 'Choose one of the listed auto-lock times.' }, { status: 400 });
    }
    if (!(await setAppLockAutoLock(user.id, body.autoLockSeconds))) {
      return NextResponse.json({ success: false, error: 'App lock is not turned on.' }, { status: 404 });
    }
    return NextResponse.json({ success: true, data: await getAppLockStatus(user.id) });
  } catch (err) {
    return appLockErrorResponse(request, err, 'app-lock PATCH');
  }
}

/** DELETE { pin }: turn the lock off on every device. */
export async function DELETE(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  try {
    const body = await readBody(request);
    if (!(await isFreshSession(request))) {
      const denied = await requireCurrentPin(request, user.id, body.pin);
      if (denied) return denied;
    }
    await removeAppLock(user.id);
    return NextResponse.json({ success: true, data: { enabled: false } });
  } catch (err) {
    return appLockErrorResponse(request, err, 'app-lock DELETE');
  }
}
