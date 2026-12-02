import { describe, it, expect, afterEach, vi } from 'vitest';
import { cachedJson } from '@/lib/client/marketPrefetch';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('cachedJson cache ownership cleanup', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('evicts the cache entry when the owning request fails or rejects', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, value: 42 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );

    const url = '/api/market/TEST-OWN-1/quote';
    await cachedJson(url, 60_000);
    await expect(cachedJson(url, 60_000)).rejects.toThrow('network error');
    const recovered = await cachedJson<{ success: boolean; value: number }>(url, 60_000);
    expect(recovered.value).toBe(42);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not delete a newer forced entry when a superseded request resolves with failure or rejects', async () => {
    const firstNonOk = deferred<Response>();
    const secondOk = deferred<Response>();
    const urlNonOk = '/api/market/TEST-RACE-NONOK/quote';

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      if (input === urlNonOk) {
        return fetchMock.mock.calls.length === 1 ? firstNonOk.promise : secondOk.promise;
      }
      throw new Error(`Unexpected URL: ${String(input)}`);
    });

    const p1 = cachedJson<{ success: boolean }>(urlNonOk, 60_000);
    const p2 = cachedJson<{ success: boolean; v: number }>(urlNonOk, 60_000, { force: true });

    secondOk.resolve(
      new Response(JSON.stringify({ success: true, v: 2 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    expect(await p2).toEqual({ success: true, v: 2 });

    // Older request settles late with non-OK status: must NOT delete p2's cached entry.
    firstNonOk.resolve(
      new Response(JSON.stringify({ success: false }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await p1;

    const cachedAfter = await cachedJson<{ success: boolean; v: number }>(urlNonOk, 60_000);
    expect(cachedAfter).toEqual({ success: true, v: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Same ownership guard on rejection path.
    const firstReject = deferred<Response>();
    const secondRejectOk = deferred<Response>();
    const urlReject = '/api/market/TEST-RACE-REJECT/quote';
    let rejectCalls = 0;
    fetchMock.mockImplementation((input) => {
      if (input === urlReject) {
        rejectCalls++;
        return rejectCalls === 1 ? firstReject.promise : secondRejectOk.promise;
      }
      throw new Error(`Unexpected URL: ${String(input)}`);
    });

    const r1 = cachedJson(urlReject, 60_000);
    const r2 = cachedJson<{ success: boolean; v: number }>(urlReject, 60_000, { force: true });

    secondRejectOk.resolve(
      new Response(JSON.stringify({ success: true, v: 9 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    expect(await r2).toEqual({ success: true, v: 9 });

    firstReject.reject(new Error('stale timeout'));
    await expect(r1).rejects.toThrow('stale timeout');

    const cachedAfterReject = await cachedJson<{ success: boolean; v: number }>(urlReject, 60_000);
    expect(cachedAfterReject).toEqual({ success: true, v: 9 });
    expect(rejectCalls).toBe(2);
  });
});
