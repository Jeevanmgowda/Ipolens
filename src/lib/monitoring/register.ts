import { checkEnv } from '@/lib/env';
import { logger, setErrorSink } from '@/lib/logger.util';
import { createErrorReporter, parseDsn } from '@/lib/monitoring/errorTracker';
import { afterResponse } from '@/lib/server/afterResponse';

/** Start-up work for the Node.js runtime: connects the error tracker and checks the environment. */
export function registerMonitoring(): void {
  const target = parseDsn(process.env.SENTRY_DSN);
  if (target) {
    const report = createErrorReporter(target);
    // Sent after the response, which also keeps a serverless instance alive until it is delivered.
    setErrorSink((entry) => afterResponse(() => report(entry)));
  }

  // Reported, not fatal: a wrong optional variable must not take the site down. Deployments
  // are stopped earlier by `npm run env:check`.
  const { errors, warnings } = checkEnv();
  if (errors.length > 0) logger.error('Environment check failed', { problems: errors });
  if (warnings.length > 0 && process.env.NODE_ENV === 'production') logger.warn('Environment check', { problems: warnings });
}
