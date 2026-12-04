import { NextResponse } from 'next/server';
import { DbRepositoryService } from '@/lib/services/db-repository.service';
import { NotificationBodySchema, firstIssue } from '@/lib/security/schemas';
import { getAuthenticatedUser, unauthorizedResponse } from '@/lib/security/session';
import { publicErrorMessage } from '@/lib/security/apiError';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const user = await getAuthenticatedUser(request);
  if (!user) return unauthorizedResponse();
  const userId = user.id;

  const notifications = await DbRepositoryService.getNotifications(userId);

  return NextResponse.json({
    success: true,
    data: notifications,
    unreadCount: notifications.filter((n: { read: boolean }) => !n.read).length,
  });
}

export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return unauthorizedResponse();
    const userId = user.id;

    const parsed = NotificationBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: firstIssue(parsed.error) }, { status: 400 });
    }
    const { action, id } = parsed.data;

    if (action === 'markRead' && id) {
      await DbRepositoryService.markNotificationRead(id, userId);
      return NextResponse.json({ success: true, message: 'Notification marked as read' });
    }

    if (action === 'markAllRead') {
      await DbRepositoryService.markAllNotificationsRead(userId);
      return NextResponse.json({ success: true, message: 'All notifications marked as read' });
    }

    if (action === 'delete' && id) {
      await DbRepositoryService.deleteNotification(id, userId);
      return NextResponse.json({ success: true, message: 'Notification deleted' });
    }

    if (action === 'deleteAll') {
      await DbRepositoryService.deleteAllNotifications(userId);
      return NextResponse.json({ success: true, message: 'All notifications deleted' });
    }

    // Notifications are created only by the server (allotment alerts); clients may read or delete their own.
    return NextResponse.json({ success: false, error: 'Unsupported action.' }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ success: false, error: publicErrorMessage(err) }, { status: 500 });
  }
}
