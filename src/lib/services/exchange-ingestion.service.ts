import { IpoService } from '@/services/ipoService';
import { getRedisClient } from '../redis';

const redis = getRedisClient();

export interface SubscriptionSnapshot {
  symbol: string;
  qibMultiple: number;
  niiMultiple: number;
  sNiiMultiple: number; // Small NII (₹2L - ₹10L)
  bNiiMultiple: number; // Big NII (> ₹10L)
  riiMultiple: number;  // Retail Individual Investors (<= ₹2L)
  totalMultiple: number;
  updatedAt: string;
  source?: string;
  /** False when no bidding data exists yet (upcoming issue, or no source reachable): odds are unknown. */
  available: boolean;
}

export interface CategoryAllotmentOdds {
  category: 'Retail' | 'sNII' | 'bNII';
  multiple: number;
  lotteryProbability: number; // 0 to 1
  oddsRatioText: string;      // e.g. "1 in 4.2" or "100% (Undersubscribed)"
  minLotRule: string;
}


export class ExchangeIngestionService {
  private static NSE_BASE = 'https://www.nseindia.com';
  private static cachedCookie = '';
  private static cookieExpiry = 0;

  /**
   * Performs session-cookie handshake with root NSE domain with caching
   */
  static async fetchNseSessionCookies(): Promise<string> {
    const now = Date.now();
    if (this.cachedCookie && now < this.cookieExpiry) {
      return this.cachedCookie;
    }

    try {
      const response = await fetch(this.NSE_BASE, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.5',
        },
        signal: AbortSignal.timeout(3500),
      });
      const rawCookies = response.headers.get('set-cookie') || '';
      const cookieHeader = rawCookies
        .split(',')
        .map((c) => c.split(';')[0])
        .join('; ');

      this.cachedCookie = cookieHeader;
      this.cookieExpiry = now + 10 * 60 * 1000; // 10 minutes cache
      return cookieHeader;
    } catch (err) {
      console.warn('[ExchangeIngestion] NSE cookie handshake notice:', (err as Error)?.message || 'offline');
      return '';
    }
  }

  /**
   * Queries official live subscription bidding telemetry and caches snapshot in Redis
   */
  static async syncLiveSubscription(symbol: string): Promise<SubscriptionSnapshot> {
    const cleanSymbol = symbol.toUpperCase().trim();

    // 1. Check Redis cache first
    try {
      const cached = await redis.get(`subscription:${cleanSymbol}`);
      if (cached) {
        return JSON.parse(cached);
      }
    } catch {
      // ignore cache read error
    }

    // 2. Query official live subscription endpoint if exchange is reachable
    const cookies = await this.fetchNseSessionCookies();

    try {
      const res = await fetch(`${this.NSE_BASE}/api/ipo-detail-bid-info?symbol=${encodeURIComponent(cleanSymbol)}`, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
          'Cookie': cookies,
          'Referer': `${this.NSE_BASE}/market-data/all-upcoming-issues-ipo`,
          'Accept': 'application/json',
        },
        signal: AbortSignal.timeout(3500),
      });

      if (res.ok) {
        const data = await res.json();
        const nii = parseFloat(data.niiSubscriptionRate || '0') || 0;
        const rii = parseFloat(data.retailSubscriptionRate || '0') || 0;
        const qib = parseFloat(data.qibSubscriptionRate || '0') || 0;
        const total = parseFloat(data.totalSubscriptionRate || '0') || 0;

        // sNII / bNII split when NSE reports it; otherwise both use the overall NII figure.
        const sNii = data.sniiSubscriptionRate ? parseFloat(data.sniiSubscriptionRate) : nii;
        const bNii = data.bniiSubscriptionRate ? parseFloat(data.bniiSubscriptionRate) : nii;

        const snapshot: SubscriptionSnapshot = {
          symbol: cleanSymbol,
          qibMultiple: qib,
          niiMultiple: nii,
          sNiiMultiple: sNii,
          bNiiMultiple: bNii,
          riiMultiple: rii,
          totalMultiple: total,
          updatedAt: new Date().toISOString(),
          source: 'NSE bid data',
          available: total > 0 || rii > 0 || nii > 0 || qib > 0,
        };

        // Cache volatile subscription state in Redis (5 min TTL)
        await redis.set(`subscription:${cleanSymbol}`, JSON.stringify(snapshot), 'EX', 300);
        return snapshot;
      }
    } catch (err) {
      console.warn(`[ExchangeIngestion] Bid telemetry query notice for ${cleanSymbol}:`, (err as Error)?.message || 'offline');
    }

    // 3. Fall back to the subscription recorded in the IPO database (from the scheduled sync).
    //    With no figures anywhere, report that none exist: no benchmark or baseline is invented.
    const ipo = await IpoService.getIpoDetails(cleanSymbol).catch(() => null);
    const rii = ipo?.retailSubscription ?? 0;
    const nii = ipo?.niiSubscription ?? 0;
    const qib = ipo?.qibSubscription ?? 0;
    const total = ipo?.currentSubscription ?? 0;
    const available = rii > 0 || nii > 0 || qib > 0 || total > 0;
    const snapshot: SubscriptionSnapshot = {
      symbol: cleanSymbol,
      qibMultiple: qib,
      niiMultiple: nii,
      sNiiMultiple: nii,
      bNiiMultiple: nii,
      riiMultiple: rii,
      totalMultiple: total,
      updatedAt: available && ipo?.subscriptionUpdatedAt ? ipo.subscriptionUpdatedAt : new Date().toISOString(),
      source: available ? 'IPOLENS database (exchange subscription data)' : 'No bidding data yet',
      available,
    };

    await redis.set(`subscription:${cleanSymbol}`, JSON.stringify(snapshot), 'EX', 120);
    return snapshot;
  }

  /**
   * Calculates individual lottery allotment probabilities for a single application in each category
   */
  static calculateOdds(multiple: number): { probability: number; oddsText: string } {
    if (multiple <= 1) {
      return {
        probability: 1.0,
        oddsText: '100% (Guaranteed Allotment)',
      };
    }
    const prob = 1 / multiple;
    return {
      probability: prob,
      oddsText: `1 in ${multiple.toFixed(1)} (${(prob * 100).toFixed(1)}%)`,
    };
  }
}
