import { describe, it, expect, afterEach, vi } from 'vitest';
import { fetchText, UpstreamError } from '@/lib/ingestion/http';

describe('ingestion http retry backoff and cancellation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('interrupts retry backoff immediately when externalSignal aborts and cleans up timer and listener', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const controller = new AbortController();
    const removeListenerSpy = vi.spyOn(controller.signal, 'removeEventListener');

    const fetchMock = vi.fn(async () => new Response('upstream busy', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    const pending = fetchText('TestSource', 'https://example.com/feed', {
      retries: 2,
      timeoutMs: 5000,
      signal: controller.signal,
    }).catch((err) => err);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    controller.abort(new DOMException('Caller cancelled', 'AbortError'));

    const err = await pending;
    expect(err).toBeInstanceOf(UpstreamError);
    expect((err as Error).message).toMatch(/Caller cancelled/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(clearTimeoutSpy).toHaveBeenCalled();
    expect(removeListenerSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('preserves retry backoff delay and removes abort listener when externalSignal does not abort', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const controller = new AbortController();
    const removeListenerSpy = vi.spyOn(controller.signal, 'removeEventListener');

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('upstream busy', { status: 503 }))
      .mockResolvedValueOnce(new Response('ok-body', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const pending = fetchText('TestSource', 'https://example.com/feed', {
      retries: 1,
      timeoutMs: 5000,
      signal: controller.signal,
    });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // Before the 1000ms first backoff expires, the retry must not have fired yet.
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    const body = await pending;
    expect(body).toBe('ok-body');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(removeListenerSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});
