import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestDatabase } from './helpers/testDb';
import { getDb, schema } from '@/db';
import { DbRepositoryService } from '@/lib/services/db-repository.service';
import { parseBrokerCsv } from '@/services/brokerParser';
import type { FamilyPanProfile } from '@/types/pan';

/** Holdings and family-PAN persistence against a real Postgres (PGlite + every migration). */

let close: () => Promise<void>;
beforeEach(async () => {
  ({ close } = await createTestDatabase());
});
afterEach(async () => {
  await close();
});

const USER = 'user_portfolio_a';
const OTHER = 'user_portfolio_b';

const parse = (rows: string) => parseBrokerCsv(`Instrument,ISIN,Qty.,Avg. cost,LTP\n${rows}`).importedHoldings;

describe('portfolio holdings persistence', () => {
  it('re-importing the same statement updates holdings instead of duplicating them', async () => {
    const csv = 'INFY,INE009A01021,10,1500,1890\nTCS,INE467B01029,5,3400,3800';
    await DbRepositoryService.saveHoldings(parse(csv), USER);
    await DbRepositoryService.saveHoldings(parse(csv), USER);
    expect(await DbRepositoryService.countHoldings(USER)).toBe(2);

    await DbRepositoryService.saveHoldings(parse('INFY,INE009A01021,25,1600,1950'), USER);
    const holdings = await DbRepositoryService.getHoldings(USER);
    expect(holdings).toHaveLength(2);
    const infy = holdings.find((h) => h.symbol === 'INFY')!;
    expect(infy.quantity).toBe(25);
    expect(infy.averageBuyPrice).toBe(1600);
  });

  it('replaces rows left by older imports that used random ids', async () => {
    await getDb().insert(schema.portfolioHoldingsTable).values({
      id: 'hold_1700000000000_0',
      userId: USER,
      symbol: 'INFY',
      isin: 'INE009A01021',
      companyName: 'Infosys Ltd',
      quantity: '10',
      averageBuyPrice: '1500.00',
      currentPrice: '1890.00',
    });
    await DbRepositoryService.saveHoldings(parse('INFY,INE009A01021,12,1500,1890'), USER);
    const holdings = await DbRepositoryService.getHoldings(USER);
    expect(holdings).toHaveLength(1);
    expect(holdings[0].quantity).toBe(12);
  });

  it('replace mode drops sold stocks but keeps IPO-allotment rows from the P&L sync', async () => {
    await getDb().insert(schema.portfolioHoldingsTable).values({
      id: `ipo_${USER}_TATATECH`,
      userId: USER,
      symbol: 'TATATECH',
      isin: 'INE142M01025',
      companyName: 'Tata Technologies Ltd',
      quantity: '30',
      averageBuyPrice: '500.00',
      currentPrice: '945.00',
      isIpoAllotment: true,
      importedFromBroker: 'IPO allotment',
    });
    await DbRepositoryService.saveHoldings(parse('INFY,INE009A01021,10,1500,1890\nTCS,INE467B01029,5,3400,3800'), USER);
    await DbRepositoryService.saveHoldings(parse('INFY,INE009A01021,10,1500,1890'), USER, { replace: true });

    const symbols = (await DbRepositoryService.getHoldings(USER)).map((h) => h.symbol).sort();
    expect(symbols).toEqual(['INFY', 'TATATECH']);
  });

  it('stores fractional units and keeps users isolated', async () => {
    const units = parseBrokerCsv('Symbol,Quantity,Buy Price,LTP\nNIFTYBEES,12.5,250,270').importedHoldings;
    await DbRepositoryService.saveHoldings(units, USER);
    await DbRepositoryService.saveHoldings(units, OTHER);

    const mine = await DbRepositoryService.getHoldings(USER);
    expect(mine[0].quantity).toBe(12.5);
    expect(mine[0].currentValue).toBe(3375);
    // Same security, different users: distinct primary keys.
    const theirs = await DbRepositoryService.getHoldings(OTHER);
    expect(theirs[0].id).not.toBe(mine[0].id);

    expect(await DbRepositoryService.deleteHolding(mine[0].id, OTHER)).toBe(false);
    expect(await DbRepositoryService.deleteHolding(mine[0].id, USER)).toBe(true);
    expect(await DbRepositoryService.countHoldings(USER)).toBe(0);
    expect(await DbRepositoryService.countHoldings(OTHER)).toBe(1);
  });

  it('batches large imports in one transaction', async () => {
    const rows = Array.from({ length: 1200 }, (_, i) => `S${i},,${i + 1},100,110`).join('\n');
    const holdings = parseBrokerCsv(`Instrument,ISIN,Qty.,Avg. cost,LTP\n${rows}`).importedHoldings;
    expect(holdings).toHaveLength(1200);
    await DbRepositoryService.saveHoldings(holdings, USER);
    expect(await DbRepositoryService.countHoldings(USER)).toBe(1200);
  });
});

describe('family PAN persistence', () => {
  const profile = (id: string): FamilyPanProfile => ({
    id,
    name: 'Sample Self',
    relationship: 'Self',
    pan: 'AAAPA1111A',
    broker: 'Zerodha',
    createdAt: new Date().toISOString(),
  });

  it('lets only one of two concurrent requests register the same PAN', async () => {
    const results = await Promise.all([
      DbRepositoryService.createPanIfAbsent(profile('pan_a'), USER, 'AAAPA1111A'),
      DbRepositoryService.createPanIfAbsent(profile('pan_b'), USER, 'AAAPA1111A'),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await DbRepositoryService.getPans(USER)).toHaveLength(1);

    // Another user may register the same PAN (e.g. a shared family member).
    expect(await DbRepositoryService.createPanIfAbsent(profile('pan_c'), OTHER, 'AAAPA1111A')).not.toBeNull();
  });

  it('stores the PAN masked and encrypted, and finds it by hash', async () => {
    await DbRepositoryService.createPanIfAbsent(profile('pan_a'), USER, 'AAAPA1111A');
    const [row] = await getDb().select().from(schema.familyPansTable);
    expect(row.pan).toBe('AAAPA****A');
    expect(row.panEncrypted).not.toContain('AAAPA1111A');
    expect(await DbRepositoryService.userOwnsFamilyPan(USER, 'aaapa1111a')).toBe(true);
    expect(await DbRepositoryService.userOwnsFamilyPan(OTHER, 'AAAPA1111A')).toBe(false);
  });

  it('reports whether a delete removed anything', async () => {
    await DbRepositoryService.createPanIfAbsent(profile('pan_a'), USER, 'AAAPA1111A');
    expect(await DbRepositoryService.deletePan('pan_a', OTHER)).toBe(false);
    expect(await DbRepositoryService.deletePan('pan_missing', USER)).toBe(false);
    expect(await DbRepositoryService.deletePan('pan_a', USER)).toBe(true);
  });
  it('reveals the full PAN only to the owning user', async () => {
    await DbRepositoryService.createPanIfAbsent(profile('pan_a'), USER, 'AAAPA1111A');
    const [listed] = await DbRepositoryService.getPans(USER);
    expect(listed.pan).not.toBe('AAAPA1111A');
    expect(await DbRepositoryService.revealPan(USER, 'pan_a')).toBe('AAAPA1111A');
    expect(await DbRepositoryService.revealPan(OTHER, 'pan_a')).toBeNull();
    expect(await DbRepositoryService.revealPan(USER, 'pan_missing')).toBeNull();
  });
});
