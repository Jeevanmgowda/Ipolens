import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/market/stream/route';
import { openMarketStream } from '@/lib/marketStream';
import { MarketService } from '@/services/marketService';

const OPEN = new Date('2026-12-28T05:00:00Z'); // Monday 10:30 IST
const CLOSED = new Date('2026-12-27T05:00:00Z'); // Sunday

const connect = () => GET(new NextRequest('http://localhost/api/market/stream?symbols=SWIGGY'));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('market stream server cost', () => {
  it('polls quotes while the market is open and stops when the reader disconnects', async () => {
    vi.useFakeTimers({ now: OPEN });
    const quote = vi.spyOn(MarketService, 'getQuote').mockRejectedValue(new Error('offline'));
    const res = await connect();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(quote).toHaveBeenCalledTimes(2);
    await res.body!.cancel();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(quote).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not poll while the market is closed and ends before the 300s function limit', async () => {
    vi.useFakeTimers({ now: CLOSED });
    const quote = vi.spyOn(MarketService, 'getQuote');
    await connect();
    await vi.advanceTimersByTimeAsync(285_000);
    expect(quote).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('openMarketStream', () => {
  const setup = (now: Date) => {
    vi.useFakeTimers({ now });
    const sources: { readyState: number; close: () => void }[] = [];
    vi.stubGlobal('EventSource', class {
      static CLOSED = 2;
      readyState = 1;
      constructor() { sources.push(this); }
      close() { this.readyState = 2; }
    });
    const doc = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal('document', doc);
    return { sources, doc };
  };

  it('closes when the tab is hidden and reopens when it returns', () => {
    const { sources, doc } = setup(OPEN);
    const stop = openMarketStream('/s', { onMessage: () => {} });
    expect(sources).toHaveLength(1);
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(sources[0].readyState).toBe(2);
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(sources).toHaveLength(2);
    stop();
    expect(sources[1].readyState).toBe(2);
  });

  it('opens nothing while the market is closed', () => {
    const { sources } = setup(CLOSED);
    openMarketStream('/s', { onMessage: () => {} })();
    expect(sources).toHaveLength(0);
  });
});
