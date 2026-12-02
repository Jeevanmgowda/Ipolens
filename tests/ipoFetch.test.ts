import { afterEach, describe, it, expect, vi } from 'vitest';
import { IpoFetchService } from '../src/services/ipoFetchService';

describe('IpoFetchService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should merge IPO records from the multi-source pipeline', async () => {
    vi.spyOn(IpoFetchService, 'fetchNseData').mockResolvedValue({
      current: [{ companyName: 'Acme Technologies Ltd', symbol: 'ACME', issuePrice: '100 - 110' }],
      upcoming: [],
      past: [],
    });
    vi.spyOn(IpoFetchService, 'fetchBseData').mockResolvedValue([
      { Scrip_Name: 'Acme Technologies Limited', Status: 'L', Price_Band: '100 - 110' },
    ]);
    vi.spyOn(IpoFetchService, 'fetchInvestorGainData').mockResolvedValue([
      {
        Name: '<a href="/ipo/acme">Acme Technologies</a>',
        GMP: '₹<b>15</b> (13.64%)',
        Sub: '2.5',
        '~ipo_status1': 'O',
      },
    ]);

    const records = await IpoFetchService.getMergedIpos(true);
    const record = records.find(({ symbol }) => symbol === 'ACME');

    expect(record).toMatchObject({
      companyName: 'Acme Technologies Limited',
      exchanges: ['BSE', 'NSE'],
      status: 'Active',
      gmp: { value: 15, percent: 13.64 },
      subscriptionTimes: '2.5x',
    });
  });
});
