import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/ipos/open/route';
import { proxy } from '@/proxy';
import { IpoService } from '@/services/ipoService';

type Loaded = Awaited<ReturnType<typeof IpoService.getIposWithMeta>>;
afterEach(() => void vi.restoreAllMocks());

describe('CDN caching of public IPO lists', () => {
  const load = (over: Partial<Loaded>) => {
    vi.spyOn(IpoService, 'getIposWithMeta').mockResolvedValue({ items: [], source: 'database', ...over } as Loaded);
    return GET(new Request('http://localhost/api/ipos/open'));
  };

  it('caches healthy data briefly, and never fallback data or errors', async () => {
    expect((await load({})).headers.get('cache-control')).toContain('s-maxage=15');
    expect((await load({ warning: 'database-empty' })).headers.get('cache-control')).toBe('no-store');
    vi.spyOn(IpoService, 'getIposWithMeta').mockRejectedValue(new Error('down'));
    expect((await GET(new Request('http://localhost/api/ipos/open'))).headers.get('cache-control')).toBeNull();
  });

  it('keeps origins apart in shared caches', async () => {
    const res = await proxy(new NextRequest('http://localhost:3000/api/ipos/open', { headers: { host: 'localhost:3000' } }));
    expect(res.headers.get('vary')).toContain('Origin');
  });
});
