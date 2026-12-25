import type { Instrumentation } from 'next';
import { logger } from '@/lib/logger.util';

/** Runs once per server instance, before the first request. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerMonitoring } = await import('@/lib/monitoring/register');
    registerMonitoring();
  }
}

/** Errors Next.js catches itself: thrown while rendering or out of a route handler. */
export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  const requestId = request.headers['x-request-id'];
  logger.error('Unhandled request error', {
    err: error,
    route: `${request.method} ${context.routePath}`,
    routeType: context.routeType,
    ...(typeof requestId === 'string' ? { requestId } : {}),
  });
};
