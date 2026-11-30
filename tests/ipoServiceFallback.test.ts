import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { IpoService } from '@/services/ipoService';
import { clearSupabaseIpoCache } from '@/services/supabaseIpoProvider';
import { extractDetailPayload, parseDetailPayload } from '@/lib/ingestion/investorgain';
import { ingestIgDetail } from '@/lib/ingestion/ipo-ingestion.service';
import { ipoDataNotice } from '@/lib/utils/ipoDataNotice';
import type { LiveMarketIpoItem } from '@/types/liveMarket';
import { createTestDatabase } from './helpers/testDb';

const fx = (f: string) => fs.readFileSync(path.join(__dirname, 'fixtures/ingestion', f), 'utf8');

// Private static providers, reached only to stub them (no network in tests).
const providers = IpoService as unknown as {
  nseProvider: { getAllIpos: () => Promise<LiveMarketIpoItem[]>; getIpoDetails: (s: string) => Promise<LiveMarketIpoItem | null> };
  supabaseProvider: { getAllIpos: () => Promise<LiveMarketIpoItem[]> };
};

function liveItem(symbol: string, status: LiveMarketIpoItem['status']): LiveMarketIpoItem {
  return {
    id: symbol.toLowerCase(),
    symbol,
    companyName: `${symbol} Limited`,
    status,
    remainingTime: status === 'Open' ? 'Closes in 2 days' : 'Opens in 3 days',
    series: 'EQ',
  } as unknown as LiveMarketIpoItem;
}

const NSE_ITEMS = [liveItem('NSEOPEN', 'Open'), liveItem('NSEUPC', 'Upcoming')];
const savedMock = process.env.USE_MOCK_MARKET_DATA;

describe('IpoService data source fallback', () => {
  let close: () => Promise<void>;

  beforeEach(async () => {
    delete process.env.USE_MOCK_MARKET_DATA;
    clearSupabaseIpoCache();
    ({ close } = await createTestDatabase());
    vi.spyOn(providers.nseProvider, 'getAllIpos').mockResolvedValue(NSE_ITEMS);
    vi.spyOn(providers.nseProvider, 'getIpoDetails').mockImplementation(
      async (s) => NSE_ITEMS.find((i) => i.symbol === s.toUpperCase()) || null
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    clearSupabaseIpoCache();
    await close();
    if (savedMock !== undefined) process.env.USE_MOCK_MARKET_DATA = savedMock;
  });

  it('falls back to the live NSE provider when the IPO table is empty, and says so', async () => {
    const res = await IpoService.getIposWithMeta('open');
    expect(res.source).toBe('nse-fallback');
    expect(res.warning).toBe('database-empty');
    expect(res.items.map((i) => i.symbol)).toEqual(['NSEOPEN']);

    const overview = await IpoService.getOverview();
    expect(overview.dataSource).toBe('nse-fallback');
    expect(overview.dataWarning).toBe('database-empty');
    expect(overview.overview.totalTrackedCount).toBe(2);
  });

  it('uses the database, with no warning, once IPOs are ingested', async () => {
    const detail = parseDetailPayload(extractDetailPayload(fx('investorgain-detail-open.html'))!)!;
    await ingestIgDetail(detail);

    const res = await IpoService.getIposWithMeta('upcoming');
    const all = await IpoService.loadAll();
    expect(all.source).toBe('database');
    expect(all.warning).toBeUndefined();
    expect(all.items.some((i) => i.symbol === 'FOODLINK')).toBe(true);
    expect(res.source).toBe('database');
    expect(providers.nseProvider.getAllIpos).not.toHaveBeenCalled();
  });

  it('falls back when the database is unreachable instead of failing the request', async () => {
    vi.spyOn(providers.supabaseProvider, 'getAllIpos').mockRejectedValue(new Error('CONNECT_TIMEOUT'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await IpoService.getIposWithMeta('upcoming');
    expect(res.source).toBe('nse-fallback');
    expect(res.warning).toBe('database-unreachable');
    expect(res.items.map((i) => i.symbol)).toEqual(['NSEUPC']);
  });

  it('returns an empty list with a warning when every source fails', async () => {
    vi.spyOn(providers.supabaseProvider, 'getAllIpos').mockRejectedValue(new Error('down'));
    vi.spyOn(providers.nseProvider, 'getAllIpos').mockRejectedValue(new Error('NSE down'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await IpoService.getIposWithMeta('open');
    expect(res.items).toEqual([]);
    expect(res.warning).toBe('database-unreachable');
  });

  it('opens a fallback IPO card when the database does not hold it', async () => {
    const ipo = await IpoService.getIpoDetails('NSEOPEN');
    expect(ipo?.symbol).toBe('NSEOPEN');
  });
});

describe('ipoDataNotice', () => {
  it('stays quiet for normal database data', () => {
    expect(ipoDataNotice([{ success: true }, { success: true }])).toBeNull();
  });

  it('explains an empty or unreachable database', () => {
    expect(ipoDataNotice([{ success: true, dataWarning: 'database-empty' }])).toMatch(/ingest:all/);
    expect(ipoDataNotice([{ success: true, dataWarning: 'database-unreachable' }])).toMatch(/DATABASE_URL/);
  });

  it('flags when every category request failed', () => {
    expect(ipoDataNotice([null, { success: false }, null, null])).toMatch(/unavailable/);
  });
});
