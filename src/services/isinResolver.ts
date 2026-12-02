// ISIN -> NSE symbol / company name resolver for broker CSV and CAS imports.
//
// Matching is exact only (ISIN, then symbol or alias, then normalised company name).
// Substring matching was removed: it resolved e.g. "LTIMindtree" and "UltraTech" to
// L&T because their names contain "LT".

export interface IsinMapping {
  isin: string;
  symbol: string;
  companyName: string;
  sector?: string;
}

interface SecurityEntry {
  symbol: string;
  companyName: string;
  sector: string;
  /** Omitted when not verified: the entry then matches by symbol or name only. */
  isin?: string;
  /** Former or alternate trading symbols. */
  aliases?: string[];
  /** Listed through a mainboard IPO that IPOLens tracks. */
  ipo?: boolean;
}

// ISINs here must be verified against the NSE/NSDL security master before being added:
// a wrong ISIN silently relabels a user's holding as another company.
const SECURITIES: SecurityEntry[] = [
  // Major equities
  { symbol: 'RELIANCE', isin: 'INE002A01018', companyName: 'Reliance Industries Ltd', sector: 'Energy / Conglomerate' },
  { symbol: 'TCS', isin: 'INE467B01029', companyName: 'Tata Consultancy Services Ltd', sector: 'IT Services' },
  { symbol: 'HDFCBANK', isin: 'INE040A01034', companyName: 'HDFC Bank Ltd', sector: 'Banking & Financial' },
  { symbol: 'ICICIBANK', isin: 'INE090A01021', companyName: 'ICICI Bank Ltd', sector: 'Banking & Financial' },
  { symbol: 'INFY', isin: 'INE009A01021', companyName: 'Infosys Ltd', sector: 'IT Services' },
  { symbol: 'SBIN', isin: 'INE062A01020', companyName: 'State Bank of India', sector: 'Public Banking' },
  { symbol: 'HINDUNILVR', isin: 'INE030A01027', companyName: 'Hindustan Unilever Ltd', sector: 'FMCG' },
  { symbol: 'AXISBANK', isin: 'INE238A01034', companyName: 'Axis Bank Ltd', sector: 'Banking & Financial' },
  { symbol: 'LT', isin: 'INE018A01030', companyName: 'Larsen & Toubro Ltd', sector: 'Engineering & Construction' },
  { symbol: 'BAJFINANCE', isin: 'INE296A01024', companyName: 'Bajaj Finance Ltd', sector: 'NBFC' },
  { symbol: 'HCLTECH', isin: 'INE860A01027', companyName: 'HCL Technologies Ltd', sector: 'IT Services' },
  { symbol: 'WIPRO', isin: 'INE075A01022', companyName: 'Wipro Ltd', sector: 'IT Services' },
  { symbol: 'ITC', isin: 'INE154A01025', companyName: 'ITC Ltd', sector: 'FMCG & Hotels' },
  { symbol: 'ADANIENT', isin: 'INE423A01024', companyName: 'Adani Enterprises Ltd', sector: 'Metals & Energy' },
  { symbol: 'ADANIPORTS', isin: 'INE742F01042', companyName: 'Adani Ports and Special Economic Zone Ltd', sector: 'Infrastructure' },
  { symbol: 'BHARTIARTL', isin: 'INE397D01024', companyName: 'Bharti Airtel Ltd', sector: 'Telecom' },
  { symbol: 'TATAMOTORS', isin: 'INE155A01022', companyName: 'Tata Motors Ltd', sector: 'Automotive' },
  { symbol: 'TATASTEEL', isin: 'INE081A01020', companyName: 'Tata Steel Ltd', sector: 'Metals & Mining' },

  // IPO-listed companies
  { symbol: 'BAJAJHFL', isin: 'INE377Y01014', companyName: 'Bajaj Housing Finance Ltd', sector: 'Housing Finance', ipo: true },
  { symbol: 'TATATECH', isin: 'INE142M01025', companyName: 'Tata Technologies Ltd', sector: 'Engineering R&D', ipo: true },
  { symbol: 'SWIGGY', isin: 'INE00H001014', companyName: 'Swiggy Ltd', sector: 'Consumer Internet', ipo: true },
  { symbol: 'HYUNDAI', companyName: 'Hyundai Motor India Ltd', sector: 'Automotive', ipo: true },
  { symbol: 'FIRSTCRY', companyName: 'Brainbees Solutions Ltd', sector: 'Omnichannel Retail', ipo: true },
  { symbol: 'ETERNAL', isin: 'INE758T01015', companyName: 'Eternal Ltd (formerly Zomato)', sector: 'Consumer Internet', aliases: ['ZOMATO'], ipo: true },
  { symbol: 'PAYTM', isin: 'INE982J01020', companyName: 'One 97 Communications Ltd', sector: 'Fintech', ipo: true },
  { symbol: 'POLICYBZR', isin: 'INE417T01026', companyName: 'PB Fintech Ltd', sector: 'Fintech Insurance', ipo: true },
  { symbol: 'NYKAA', isin: 'INE388Y01029', companyName: 'FSN E-Commerce Ventures Ltd', sector: 'Beauty & Fashion', ipo: true },
  { symbol: 'IREDA', isin: 'INE202E01016', companyName: 'Indian Renewable Energy Development Agency Ltd', sector: 'Green Energy Finance', ipo: true },
  { symbol: 'ATHER', companyName: 'Ather Energy Ltd', sector: 'EV Mobility', ipo: true },
];

/** Upper-cases and drops punctuation and corporate suffixes so "Infosys Limited" == "INFOSYS LTD.". */
export function normalizeCompanyName(name: string): string {
  return name
    .toUpperCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\b(LIMITED|LTD|PVT|PRIVATE|THE|INDIA)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strips exchange series suffixes such as "-EQ", "-BE", "-SM". */
export function normalizeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/[-_. ]?(EQ|BE|SM|BZ|ST)$/, '').replace(/\s+/g, '');
}

/** Indian ISIN: "IN", 9 alphanumerics, 1 check digit. */
export function isValidIsin(isin: string): boolean {
  return /^IN[A-Z0-9]{9}[0-9]$/.test(isin);
}

// O(1) indexes built once at module load.
const BY_ISIN = new Map<string, SecurityEntry>();
const BY_SYMBOL = new Map<string, SecurityEntry>();
const BY_NAME = new Map<string, SecurityEntry>();
for (const entry of SECURITIES) {
  if (entry.isin) BY_ISIN.set(entry.isin, entry);
  BY_SYMBOL.set(entry.symbol, entry);
  for (const alias of entry.aliases ?? []) BY_SYMBOL.set(alias, entry);
  BY_NAME.set(normalizeCompanyName(entry.companyName), entry);
}

export interface ResolvedSecurity {
  symbol: string;
  companyName: string;
  /** Valid ISIN, or '' when none was supplied and none is known. Never fabricated. */
  isin: string;
  sector: string;
  isIpoListing: boolean;
  /** How the match was made; 'none' means the raw values were passed through. */
  matchedBy: 'isin' | 'symbol' | 'name' | 'none';
}

/**
 * Resolves an ISIN code or raw broker text to a normalized stock symbol and company name.
 * A valid ISIN supplied by the broker is always kept, even when it is not in the dictionary.
 */
export function resolveIsinOrSymbol(rawIsin?: string, rawSymbol?: string, rawName?: string): ResolvedSecurity {
  const cleanIsin = (rawIsin || '').trim().toUpperCase();
  const isin = isValidIsin(cleanIsin) ? cleanIsin : '';
  const cleanSymbol = normalizeSymbol(rawSymbol || '');
  const cleanName = (rawName || '').trim();

  const toResult = (entry: SecurityEntry, matchedBy: ResolvedSecurity['matchedBy']): ResolvedSecurity => ({
    isin: isin || entry.isin || '',
    symbol: entry.symbol,
    companyName: entry.companyName,
    sector: entry.sector,
    isIpoListing: Boolean(entry.ipo),
    matchedBy,
  });

  const byIsin = isin ? BY_ISIN.get(isin) : undefined;
  if (byIsin) return toResult(byIsin, 'isin');

  // A known ISIN that is not in the dictionary identifies a different security than any
  // symbol/name guess would, so only fall back to symbol/name when the ISIN is absent or
  // when the dictionary entry carries no ISIN to contradict it.
  const bySymbol = cleanSymbol ? BY_SYMBOL.get(cleanSymbol) : undefined;
  if (bySymbol && (!isin || !bySymbol.isin)) return toResult(bySymbol, 'symbol');

  const byName = cleanName ? BY_NAME.get(normalizeCompanyName(cleanName)) : undefined;
  if (byName && (!isin || !byName.isin)) return toResult(byName, 'name');

  return {
    isin,
    symbol: cleanSymbol || normalizeSymbol(cleanName).slice(0, 32) || 'UNKNOWN',
    companyName: cleanName || cleanSymbol || 'Unknown Instrument',
    sector: 'Equity',
    isIpoListing: false,
    matchedBy: 'none',
  };
}
