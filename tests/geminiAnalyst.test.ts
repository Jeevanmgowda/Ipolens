import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { analyzeDrhpFiling, DrhpDocumentRequiredError } from '../src/services/geminiAnalyst';

const customDrhp = `
  Company: QuantumEdge Semiconductor India Ltd
  Issue Size: 1,200 Cr
  Business: QuantumEdge designs high-efficiency micro-controllers for automotive ECUs and renewable inverters.
  Financials: FY24 Revenue grew 48% YoY, EBITDA Margin: 31.5%, Net Debt: Zero debt.
  Key Risks: Single foundry reliance in Taiwan for wafer fabrication; geopolitical tensions.
  Customer Concentration: Top 3 OEM clients account for 62% of revenue, a concentration risk.
`;

describe('Legacy DRHP analyst (offline, no AI key)', () => {
  beforeEach(() => {
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('GOOGLE_API_KEY', '');
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['NSE', 'National Stock Exchange of India Ltd'],
    ['SONA', 'Sonaselection India Limited'],
    ['JPL', 'Jio Platforms Limited'],
    ['UNKNOWNCO', 'Unknown Technologies Ltd'],
  ])('refuses to produce an analysis for %s without a document', async (sym, name) => {
    await expect(analyzeDrhpFiling(sym, name)).rejects.toBeInstanceOf(DrhpDocumentRequiredError);
  });

  it('quotes the supplied document and reports only figures it contains', async () => {
    const analysis = await analyzeDrhpFiling('QUANTUMEDGE', 'QuantumEdge Semiconductor India Ltd', customDrhp, 'user-test-1');

    expect(analysis.symbol).toBe('QUANTUMEDGE');
    // No AI: no verdict is guessed.
    expect(analysis.verdict).toBe('Neutral');
    expect(analysis.confidenceScore).toBe(0);
    expect(analysis.financials.ebitdaMargin).toBe('31.5%');
    expect(analysis.financials.debtToEquity).toContain('debt-free');
    expect(analysis.financials.peRatio).toBe('Not found in document');
    expect(analysis.financials.patMargin).toBe('Not found in document');
    for (const line of [...analysis.topStrengths, ...analysis.topRisks]) {
      expect(customDrhp).toContain(line.slice(0, 30));
    }
    expect(analysis.topRisks.length).toBeGreaterThan(0);
    expect(analysis.forensicRiskMatrix).toEqual([]);
  });
});
