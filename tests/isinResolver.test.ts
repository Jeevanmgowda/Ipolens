import { describe, it, expect } from 'vitest';
import { resolveIsinOrSymbol, normalizeCompanyName, isValidIsin } from '../src/services/isinResolver';

describe('ISIN Resolution Engine', () => {
  it('should resolve standard equity ISINs accurately', () => {
    const reliance = resolveIsinOrSymbol('INE002A01018');
    expect(reliance.symbol).toBe('RELIANCE');
    expect(reliance.companyName).toContain('Reliance Industries');
    expect(reliance.matchedBy).toBe('isin');

    const infy = resolveIsinOrSymbol('INE009A01021');
    expect(infy.symbol).toBe('INFY');
  });

  it('should resolve recent IPO ISINs accurately', () => {
    expect(resolveIsinOrSymbol('INE377Y01014').symbol).toBe('BAJAJHFL');
    expect(resolveIsinOrSymbol('INE142M01025').symbol).toBe('TATATECH');
    expect(resolveIsinOrSymbol('INE00H001014').symbol).toBe('SWIGGY');
    expect(resolveIsinOrSymbol('INE00H001014').isIpoListing).toBe(true);
  });

  it('maps ISINs that used to be assigned to the wrong company', () => {
    // Zomato's (now Eternal's) ISIN was mapped to Paytm; Apollo Hospitals' to Zomato.
    expect(resolveIsinOrSymbol('INE758T01015').symbol).toBe('ETERNAL');
    expect(resolveIsinOrSymbol('INE982J01020').symbol).toBe('PAYTM');
    const apollo = resolveIsinOrSymbol('INE437A01024', 'APOLLOHOSP', 'Apollo Hospitals');
    expect(apollo.symbol).toBe('APOLLOHOSP');
    expect(apollo.isIpoListing).toBe(false);
    // Bharti Airtel / Adani Enterprises had the ISINs of Indus Towers / Adani Ports.
    expect(resolveIsinOrSymbol('INE397D01024').symbol).toBe('BHARTIARTL');
    expect(resolveIsinOrSymbol('INE742F01042').symbol).toBe('ADANIPORTS');
  });

  it('should fallback to symbol, alias or name when ISIN is unknown', () => {
    expect(resolveIsinOrSymbol('', 'ZOMATO', 'Zomato Limited').symbol).toBe('ETERNAL');
    expect(resolveIsinOrSymbol('', 'INFY-EQ').symbol).toBe('INFY');
    expect(resolveIsinOrSymbol('', '', 'INFOSYS LIMITED').symbol).toBe('INFY');
  });

  it('never matches on substrings', () => {
    // "LT" is inside LTIM / ULTRACEMCO, "SONA" inside Sonata, "NSE" inside many names.
    expect(resolveIsinOrSymbol('', 'LTIM', 'LTIMindtree Ltd').symbol).toBe('LTIM');
    expect(resolveIsinOrSymbol('', 'ULTRACEMCO', 'UltraTech Cement').symbol).toBe('ULTRACEMCO');
    const sonata = resolveIsinOrSymbol('', 'SONATSOFTW', 'Sonata Software');
    expect(sonata.symbol).toBe('SONATSOFTW');
    expect(sonata.isIpoListing).toBe(false);
  });

  it('keeps a valid broker ISIN and never fabricates one', () => {
    const unknown = resolveIsinOrSymbol('INE123X01019', 'NEWCO', 'New Co Ltd');
    expect(unknown.isin).toBe('INE123X01019');
    expect(unknown.matchedBy).toBe('none');
    expect(resolveIsinOrSymbol('', 'NEWCO').isin).toBe('');
    expect(resolveIsinOrSymbol('not-an-isin', 'NEWCO').isin).toBe('');
  });

  it('does not let a symbol guess override a contradicting ISIN', () => {
    // Broker says BAJAJHFL but sends a different company's ISIN: keep the broker's data as-is.
    const r = resolveIsinOrSymbol('INE084A01016', 'BAJAJHFL');
    expect(r.isin).toBe('INE084A01016');
    expect(r.matchedBy).toBe('none');
  });

  it('normalizes names and validates ISINs', () => {
    expect(normalizeCompanyName('Infosys Limited')).toBe(normalizeCompanyName('INFOSYS LTD.'));
    expect(isValidIsin('INE009A01021')).toBe(true);
    expect(isValidIsin('IN999INFY')).toBe(false);
  });
});
