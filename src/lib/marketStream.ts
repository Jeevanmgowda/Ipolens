import { getNseMarketStatus } from '@/lib/marketHours';

const RECHECK_MS = 60_000;

/**
 * Opens a live price stream only while the tab is visible and the exchange is open, and closes it
 * otherwise. Each open stream keeps a server function running, and prices do not move outside
 * market hours; the pages' ordinary refresh covers those times. Returns a cleanup function.
 */
export function openMarketStream(
  url: string,
  handlers: { onMessage: (event: MessageEvent) => void; onActive?: (active: boolean) => void }
): () => void {
  let source: EventSource | null = null;

  const stop = () => {
    if (!source) return;
    source.close();
    source = null;
    handlers.onActive?.(false);
  };

  const sync = () => {
    if (document.hidden || getNseMarketStatus() !== 'OPEN') return stop();
    // A source the browser gave up on (readyState CLOSED) never reconnects by itself.
    if (source && source.readyState !== EventSource.CLOSED) return;
    source = new EventSource(url);
    source.onopen = () => handlers.onActive?.(true);
    source.onmessage = handlers.onMessage;
    source.onerror = () => handlers.onActive?.(false);
  };

  sync();
  const timer = setInterval(sync, RECHECK_MS);
  document.addEventListener('visibilitychange', sync);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', sync);
    stop();
  };
}
