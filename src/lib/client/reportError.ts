/** Sends browser errors to /api/monitoring/client-error. Never throws. */

const MAX_REPORTS_PER_PAGE = 5;
const seen = new Set<string>();

export function reportClientError(error: unknown, digest?: string): void {
  try {
    const { name, message, stack } = error instanceof Error ? error : { name: 'Error', message: String(error), stack: undefined };
    const key = `${name}:${message}`;
    // "Script error." is all the browser reveals about another site's script, e.g. an extension.
    if (!message || message === 'Script error.' || name === 'AbortError' || seen.has(key) || seen.size >= MAX_REPORTS_PER_PAGE) return;
    seen.add(key);
    void fetch('/api/monitoring/client-error', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        name: name.slice(0, 100),
        message: message.slice(0, 1000),
        stack: stack?.slice(0, 4000),
        path: window.location.pathname.slice(0, 200),
        digest,
      }),
    }).catch(() => {});
  } catch {
    // Reporting must not cause errors of its own.
  }
}
