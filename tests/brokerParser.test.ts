import { describe, it, expect } from 'vitest';
import { parseBrokerCsv, detectBroker, parseAmount } from '../src/services/brokerParser';

const only = (csv: string) => {
  const r = parseBrokerCsv(csv);
  expect(r.importedHoldings).toHaveLength(1);
  return r.importedHoldings[0];
};

describe('Broker CSV Parser & Deduplication Engine', () => {
  it('should correctly detect Zerodha format from headers', () => {
    const headers = ['Instrument', 'ISIN', 'Qty.', 'Avg. cost', 'LTP', 'Cur. val', 'P&L'];
    expect(detectBroker(headers)).toBe('zerodha');
  });

  it('should correctly detect Groww format from headers', () => {
    const headers = ['Stock Name', 'Symbol', 'Shares', 'Avg Price', 'Market Price', 'Invested', 'Current Value'];
    expect(detectBroker(headers)).toBe('groww');
  });

  it('should parse valid Zerodha holdings and compute accurate P&L', () => {
    const csv = `Instrument,ISIN,Qty.,Avg. cost,LTP,Cur. val,P&L,Net chg.
BAJAJHFL,INE377Y01014,214,70.00,128.50,27499.00,12519.00,83.57%
TATATECH,INE142M01025,30,500.00,945.00,28350.00,13350.00,89.00%`;

    const result = parseBrokerCsv(csv, 'zerodha_test.csv');
    expect(result.success).toBe(true);
    expect(result.validHoldingsImported).toBe(2);
    expect(result.duplicateRowsSkipped).toBe(0);

    const holding1 = result.importedHoldings.find((h) => h.symbol === 'BAJAJHFL');
    expect(holding1).toBeDefined();
    expect(holding1?.quantity).toBe(214);
    expect(holding1?.averageBuyPrice).toBe(70);
    expect(holding1?.investedValue).toBe(14980);
    expect(holding1?.currentValue).toBe(27499);
    expect(holding1?.unrealizedPnl).toBe(12519);
    expect(holding1?.isIpoAllotment).toBe(true);
  });

  it('should deduplicate identical transaction rows', () => {
    const csvWithDuplicates = `Instrument,ISIN,Qty.,Avg. cost,LTP,Cur. val,P&L,Net chg.
INFY,INE009A01021,50,1500.00,1800.00,90000.00,15000.00,20.00%
INFY,INE009A01021,50,1500.00,1800.00,90000.00,15000.00,20.00%
TCS,INE467B01029,20,3400.00,3800.00,76000.00,8000.00,11.76%`;

    const result = parseBrokerCsv(csvWithDuplicates, 'dedup_test.csv');
    expect(result.validHoldingsImported).toBe(2);
    expect(result.duplicateRowsSkipped).toBe(1);
  });

  it('should reject invalid non-positive quantity rows and record error reason', () => {
    const corruptedCsv = `Instrument,ISIN,Qty.,Avg. cost,LTP
RELIANCE,INE002A01018,0,2400.00,2900.00
HDFCBANK,INE040A01034,-5,1400.00,1650.00
WIPRO,INE075A01022,10,450.00,520.00`;

    const result = parseBrokerCsv(corruptedCsv, 'corrupted.csv');
    expect(result.validHoldingsImported).toBe(1);
    expect(result.rejectedRowsCount).toBe(2);
    expect(result.errors[0].reason).toContain('Invalid or non-positive quantity');
  });

  it('divides total-value columns by quantity instead of using them as prices', () => {
    // Zerodha export without LTP: "Cur. val" is the position value, not a price.
    const z = only(`Instrument,ISIN,Qty.,Avg. cost,Cur. val\nINFY,INE009A01021,10,1500,18900`);
    expect(z.currentPrice).toBe(1890);
    expect(z.currentValue).toBe(18900);

    // NSDL CAS: "Market Value" is a total; no cost basis, so break-even is assumed.
    const cas = only(`ISIN,Description,Total Balance,Market Value\nINE009A01021,INFOSYS LIMITED,10,18900`);
    expect(cas.currentPrice).toBe(1890);
    expect(cas.averageBuyPrice).toBe(1890);

    // Groww "Invested" total is used only when no per-share average exists.
    const g = only(`Stock Name,Symbol,Shares,Invested,Current Value\nInfosys Ltd,INFY,10,15000,18900`);
    expect(g.averageBuyPrice).toBe(1500);
    expect(g.unrealizedPnl).toBe(3900);
  });

  it('reads Zerodha Console holdings exports', () => {
    const csv = `Symbol,ISIN,Sector,Quantity Available,Quantity Long Term,Average Price,Previous Closing Price
INFY,INE009A01021,IT,10,10,1500,1890`;
    expect(detectBroker(csv.split('\n')[0].split(','))).toBe('zerodha');
    const h = only(csv);
    expect(h.quantity).toBe(10);
    expect(h.currentPrice).toBe(1890);
  });

  it('finds the header row below report preamble lines and skips total rows', () => {
    const csv = `Holdings Statement,,,,
Client ID: XX0000,,,,
,,,,
Instrument,ISIN,Qty.,Avg. cost,LTP
INFY,INE009A01021,10,1500,1890
TCS,INE467B01029,5,3400,3800
Total,,15,,`;
    const r = parseBrokerCsv(csv);
    expect(r.validHoldingsImported).toBe(2);
    expect(r.rejectedRowsCount).toBe(0);
    expect(r.totalRowsProcessed).toBe(2);
  });

  it('merges split lots of the same security with a weighted average price', () => {
    const csv = `ISIN,Description,Balance,Avg Price,LTP
INE009A01021,INFOSYS LIMITED,10,1000,1900
INE009A01021,INFOSYS LIMITED,30,2000,1900`;
    const r = parseBrokerCsv(csv);
    expect(r.validHoldingsImported).toBe(1);
    expect(r.mergedRowsCount).toBe(1);
    expect(r.importedHoldings[0].quantity).toBe(40);
    expect(r.importedHoldings[0].averageBuyPrice).toBe(1750);
  });

  it('keeps fractional units and parses accounting-style numbers', () => {
    const h = only(`Symbol,Quantity,Buy Price,LTP\nNIFTYBEES,12.5,"₹1,250.00",270`);
    expect(h.quantity).toBe(12.5);
    expect(h.averageBuyPrice).toBe(1250);

    expect(parseAmount('(1,234.50)')).toBe(-1234.5);
    expect(parseAmount('−5')).toBe(-5);
    expect(parseAmount('83.57%')).toBe(83.57);
    expect(parseAmount('Rs. 1,00,000')).toBe(100000);
    expect(Number.isNaN(parseAmount('-'))).toBe(true);
  });

  it('gives each security a stable id so re-imports update instead of duplicate', () => {
    const csv = `Instrument,ISIN,Qty.,Avg. cost,LTP\nINFY,INE009A01021,10,1500,1890`;
    expect(parseBrokerCsv(csv).importedHoldings[0].id).toBe(parseBrokerCsv(csv).importedHoldings[0].id);
  });

  it('caps the number of reported errors but keeps the full count', () => {
    const rows = Array.from({ length: 120 }, (_, i) => `SYM${i},0,10,12`).join('\n');
    const r = parseBrokerCsv(`Symbol,Quantity,Buy Price,LTP\n${rows}`);
    expect(r.rejectedRowsCount).toBe(120);
    expect(r.errors.length).toBe(50);
  });
});
