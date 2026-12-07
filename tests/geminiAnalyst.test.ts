import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { analyzeDrhpFiling, DrhpDocumentRequiredError } from '../src/services/geminiAnalyst';

// The shared AI helper (Gemini with Groq fallback). Each test sets what it returns.
const llm = vi.hoisted(() => ({ generateJson: vi.fn() }));
vi.mock('@/lib/services/drhp/llm', () => llm);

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
    vi.stubEnv('GROQ_API_KEY', '');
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

describe('DRHP analyst with AI available', () => {
  // A long document whose figures sit deep inside it, as in a real RHP (cover and glossary first).
  const glossary = 'Definitions and Abbreviations. CAGR Compounded Annual Growth Rate. EBITDA Earnings before interest. '.repeat(400);
  const longDrhp =
    'Red Herring Prospectus of Integris Medtech Limited. ' +
    glossary +
    ' Summary of financial information. Revenue from operations for Fiscal 2026 was ₹21,450.10 million and profit for the year was ₹622.05 million. ' +
    glossary +
    ' Outstanding litigation and material legal proceedings against our Promoters: 4 tax proceedings. ' +
    glossary;

  const verdict = {
    verdict: 'Neutral',
    verdictReason: 'Diversified lab solutions business with thin margins.',
    confidenceScore: 80,
    topStrengths: ['Serves over 9,500 laboratories'],
    topRisks: ['4 tax proceedings against the promoters'],
    financials: {
      revenueCagr: '15.5% (computed)',
      ebitdaMargin: '16.45%',
      patMargin: '2.90%',
      debtToEquity: '1.15x',
      peRatio: 'Not found in document',
      industryPe: '43.81',
    },
    businessMoat: 'Integrated distribution and manufacturing.',
  };

  beforeEach(() => {
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key-123456');
    llm.generateJson.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('analyses passages from the whole document, not only its opening pages', async () => {
    llm.generateJson.mockImplementation(async (opts: { onModelUsed?: (m: string) => void }) => {
      opts.onModelUsed?.('gemini-flash-lite-latest');
      return verdict;
    });
    const analysis = await analyzeDrhpFiling('INTEGRIS', 'Integris Medtech Limited', longDrhp, 'user-ai-1');

    expect(analysis.verdict).toBe('Neutral');
    expect(analysis.confidenceScore).toBe(80);
    expect(analysis.source).toContain('gemini-flash-lite-latest');
    expect(analysis.financials.patMargin).toBe('2.90%');

    const prompt: string = llm.generateJson.mock.calls[0][0].prompt;
    // Facts from deep inside the document reach the model; the glossary alone would not do.
    expect(prompt).toContain('₹21,450.10 million');
    expect(prompt).toContain('4 tax proceedings');
    expect(prompt.length).toBeLessThan(40_000);
  });

  it('falls back to quoting the document, with no score, when the AI call fails', async () => {
    llm.generateJson.mockRejectedValue(new Error('all models busy'));
    const analysis = await analyzeDrhpFiling('INTEGRIS', 'Integris Medtech Limited', longDrhp, 'user-ai-2');
    expect(analysis.confidenceScore).toBe(0);
    expect(analysis.source).toContain('AI unavailable');
  });
});
