import { after } from 'next/server';

/**
 * Runs work after the response is sent (Next.js `after`, kept alive up to the route's maxDuration).
 * Outside a request scope (tests, scripts) it simply starts the work in the background.
 */
export function afterResponse(task: () => Promise<unknown>): void {
  try {
    after(task);
  } catch {
    void task().catch(() => {});
  }
}
