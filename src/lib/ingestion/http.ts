/** Shared HTTP helper for ingestion: browser-like headers, hard timeout, small retry budget. */

export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class UpstreamError extends Error {
  constructor(public readonly source: string, message: string, public readonly status?: number) {
    super(`[${source}] ${message}`);
    this.name = 'UpstreamError';
  }
}

function toAbortError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  return new DOMException(typeof reason === 'string' && reason ? reason : 'The operation was aborted due to timeout', 'TimeoutError');
}

function cancelBodyQuietly(res: Response): void {
  try {
    void res.body?.cancel?.()?.catch?.(() => {});
  } catch {
    // Ignore errors when the body stream is already locked or closed.
  }
}

async function readTextWithSignal(res: Response, signal: AbortSignal): Promise<string> {
  if (signal.aborted) {
    cancelBodyQuietly(res);
    throw toAbortError(signal.reason);
  }
  return await new Promise<string>((resolve, reject) => {
    const onAbort = () => {
      cancelBodyQuietly(res);
      reject(toAbortError(signal.reason));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    res.text().then(
      (text) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) {
          reject(toAbortError(signal.reason));
          return;
        }
        resolve(text);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function sleepWithSignal(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

export async function fetchText(
  source: string,
  url: string,
  init: RequestInit & { timeoutMs?: number; retries?: number } = {}
): Promise<string> {
  const { timeoutMs = 15000, retries = 2, headers, signal: externalSignal, ...rest } = init;
  const mergedHeaders = new Headers(headers);
  if (!mergedHeaders.has('User-Agent')) mergedHeaders.set('User-Agent', BROWSER_UA);
  if (!mergedHeaders.has('Accept-Language')) mergedHeaders.set('Accept-Language', 'en-US,en;q=0.9');
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (externalSignal?.aborted) {
      throw new UpstreamError(source, toAbortError(externalSignal.reason).message);
    }
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    }, timeoutMs);
    const forwardAbort = (src: AbortSignal) => () => controller.abort(src.reason);
    const onTimeout = forwardAbort(timeoutSignal);
    timeoutSignal.addEventListener('abort', onTimeout, { once: true });
    const onExternal = externalSignal ? forwardAbort(externalSignal) : undefined;
    if (externalSignal && onExternal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener('abort', onExternal, { once: true });
      }
    }
    try {
      const res = await fetch(url, {
        ...rest,
        headers: mergedHeaders,
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!res.ok) {
        cancelBodyQuietly(res);
        throw new UpstreamError(source, `HTTP ${res.status} for ${url}`, res.status);
      }
      return await readTextWithSignal(res, controller.signal);
    } catch (err) {
      lastErr = err;
      if (externalSignal?.aborted) break;
      if (err instanceof UpstreamError && err.status && err.status < 500 && err.status !== 429) break;
      if (attempt < retries) {
        await sleepWithSignal(1000 * 2 ** attempt, externalSignal);
        if (externalSignal?.aborted) {
          lastErr = toAbortError(externalSignal.reason);
          break;
        }
      }
    } finally {
      clearTimeout(timer);
      timeoutSignal.removeEventListener('abort', onTimeout);
      if (externalSignal && onExternal) {
        externalSignal.removeEventListener('abort', onExternal);
      }
    }
  }
  if (lastErr instanceof UpstreamError) throw lastErr;
  throw new UpstreamError(source, (lastErr as Error)?.message || 'request failed');
}

export async function fetchJson<T>(source: string, url: string, init: Parameters<typeof fetchText>[2] = {}): Promise<T> {
  const mergedHeaders = new Headers(init.headers);
  if (!mergedHeaders.has('Accept')) mergedHeaders.set('Accept', 'application/json');
  const text = await fetchText(source, url, { ...init, headers: mergedHeaders });
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') {
      throw new UpstreamError(source, `Unexpected JSON root from ${url}`);
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    throw new UpstreamError(source, `Non-JSON response from ${url}`);
  }
}

export function stripHtml(html: string | null | undefined): string {
  if (!html) return '';
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#8377;/g, '₹')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Parses numbers such as "₹360.76 Cr", "1,14,29,496", "5.51x"; returns null for "--" or blanks. */
export function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const cleaned = stripHtml(String(value)).replace(/[^0-9.\-]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '.') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}
