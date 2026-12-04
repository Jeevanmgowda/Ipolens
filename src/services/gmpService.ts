import { GmpHistoryPoint, GmpTrendResponse } from '@/types/liveMarket';

export class GmpService {
  private static DISCLAIMER =
    'Grey Market Premium (GMP) is an unofficial, unregulated OTC market indicator subject to counterparty risk. It does NOT represent an official exchange price or a guaranteed listing price.';

  /**
   * GMP "history" when no recorded history exists (no database): only the latest real quote,
   * as a single point. No trajectory or extra sources are invented around it; recorded
   * history comes from the database (IpoService.getStoredGmpHistory).
   */
  static getGmpHistory(
    symbol: string,
    companyName: string = symbol,
    baseGmp: number = 0,
    issuePrice: number = 100,
    timeframe: '1D' | '7D' | '1M' | 'All' = '7D'
  ): GmpTrendResponse {
    const now = new Date();
    const gmp = Math.max(0, baseGmp);
    const point: GmpHistoryPoint = {
      date:
        timeframe === '1D'
          ? now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
          : now.toLocaleDateString('en-IN', { month: 'short', day: 'numeric', timeZone: 'Asia/Kolkata' }),
      time: now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }),
      timestamp: now.getTime(),
      gmp,
      gmpPercent: issuePrice > 0 ? Number(((gmp / issuePrice) * 100).toFixed(1)) : 0,
      estimatedListingPrice: issuePrice + gmp,
    };
    const points = [point];

    return {
      symbol: symbol.toUpperCase(),
      companyName,
      currentGmp: gmp,
      gmpChange: 0,
      highestGmp: gmp,
      lowestGmp: gmp,
      timeframe,
      points,
      history: points,
      disclaimer: this.DISCLAIMER,
      sources: gmp > 0 ? [{ sourceName: 'InvestorGain', gmp, lastUpdated: 'Latest quote', reliability: 'MEDIUM' }] : [],
      consensusConfidence: gmp > 0 ? 'MEDIUM' : 'LOW',
      sourceSpreadPct: 0,
      freshnessLabel: gmp > 0 ? 'Latest quote (no recorded history)' : 'Par / No OTC Premium',
    };
  }
}
