import { describe, it, expect } from 'vitest';
import { getNseMarketStatus } from '@/lib/marketHours';

describe('getNseMarketStatus', () => {
  it.each([
    ['2026-12-04T03:44:00Z', 'CLOSED'], // Fri 09:14 IST
    ['2026-12-04T03:45:00Z', 'OPEN'], // Fri 09:15 IST
    ['2026-12-04T10:00:00Z', 'OPEN'], // Fri 15:30 IST
    ['2026-12-04T10:01:00Z', 'CLOSED'], // Fri 15:31 IST
    ['2026-12-04T13:30:00Z', 'CLOSED'], // Fri 19:00 IST
    ['2026-12-05T05:00:00Z', 'CLOSED'], // Sat
    ['2026-12-06T21:00:00Z', 'CLOSED'], // Mon 02:30 IST
  ])('%s is %s', (iso, expected) => {
    expect(getNseMarketStatus(new Date(iso))).toBe(expected);
  });
});
