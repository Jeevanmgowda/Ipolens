import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { drhpRagService } from '../src/lib/services/drhp-rag.service';
import { answerDrhpQuestion, analyzeDrhpFiling, DrhpDocumentRequiredError } from '../src/services/geminiAnalyst';

describe('DRHP RAG Model & Prospectus Ingestion Pipeline', () => {
  it('should tokenize text and filter common stop words while keeping financial tokens', () => {
    const tokens = drhpRagService.tokenize('The total revenue grew at 42.5% CAGR with ₹280 Cr EBITDA in FY24');
    expect(tokens).toContain('revenue');
    expect(tokens).toContain('42.5%');
    expect(tokens).toContain('cagr');
    expect(tokens).toContain('₹280');
    expect(tokens).toContain('ebitda');
    expect(tokens).toContain('fy24');
    expect(tokens).not.toContain('the');
    expect(tokens).not.toContain('with');
  });

  it('should expand queries with domain-specific financial synonyms', () => {
    const expanded = drhpRagService.expandQuery('What is the debt of the company?');
    expect(expanded).toContain('debt');
    expect(expanded).toContain('borrowings');
    expect(expanded).toContain('loans');
    expect(expanded).toContain('leverage');
  });

  it('should dynamically index arbitrary raw DRHP text and retrieve corresponding chunks', () => {
    const customText = `
      CHAPTER 1: OBJECTS OF THE OFFER
      The fresh issue proceeds of ₹500 Cr shall be utilized towards constructing a semiconductor cleanroom in Dholera (₹350 Cr) and general corporate purposes (₹150 Cr).
      
      CHAPTER 2: PROMOTER HOLDINGS AND DILUTION
      The promoter group holds 92% pre-issue equity shares. Post-IPO dilution will reduce holding to 74.5%, retaining strategic majority voting power.
      
      CHAPTER 3: LITIGATION
      The company has zero criminal proceedings and a single pending direct tax appeal of ₹4.2 Cr before CIT(A).
    `;

    drhpRagService.indexDocument('SEMICOMP', customText, 'SEMICOMP_Prospectus.pdf');
    const retrieved = drhpRagService.retrieveChunks('SEMICOMP', 'cleanroom semiconductor dholera', 2);

    expect(retrieved.length).toBeGreaterThan(0);
    expect(retrieved[0].snippet).toContain('semiconductor cleanroom');
    expect(retrieved[0].pageNumber).toBeGreaterThanOrEqual(1);
  });

  it('returns nothing for a symbol with no indexed document (no synthesised prospectus)', async () => {
    for (const sym of ['JIOPLAT', 'SWIGGY', 'ESDS', 'SHREESIDHI', 'RANDOMTECH']) {
      expect(drhpRagService.retrieveChunks(sym, 'objects of the issue promoter shareholding', 3)).toEqual([]);
      expect(drhpRagService.getDrhpSections(sym)).toEqual([]);
      expect(drhpRagService.getForensicRiskMatrix(sym)).toEqual([]);
      expect(drhpRagService.getGroundedCitations(sym, 3)).toEqual([]);
    }
    const result = await drhpRagService.queryRag('JIOPLAT', 'What is the promoter holding?');
    expect(result.notFound).toBe(true);
    expect(result.retrievedChunks).toEqual([]);
  });

  describe('with an indexed document', () => {
    const text = `
      Objects of the Offer: the fresh issue proceeds of 500 crore will fund a new plant in Pune and repay 120 crore of term loans.
      ${'Additional disclosure about the objects of the offer and capital expenditure schedule. '.repeat(20)}
      Capital Structure: the promoter group holds 88% before the offer and 70% after it, with an 18 month lock-in.
      ${'Further shareholding pattern disclosure for promoter and public shareholders. '.repeat(20)}
      Risk Factors: the top five customers contribute 41% of revenue, a concentration risk.
      ${'Further risk factor discussion on customer dependence and concentration. '.repeat(20)}
    `;

    beforeEach(() => {
      vi.stubEnv('GEMINI_API_KEY', '');
      vi.stubEnv('GOOGLE_API_KEY', '');
      drhpRagService.indexDocument('PUNEPLANT', text, 'PUNEPLANT_Prospectus');
    });
    afterEach(() => vi.unstubAllEnvs());

    it('answers from the document with page citations', async () => {
      const result = await drhpRagService.queryRag('PUNEPLANT', 'What is the promoter holding and lock-in period?');
      expect(result.notFound).toBe(false);
      expect(result.pageCitations.length).toBeGreaterThan(0);
      expect(result.retrievedChunks.length).toBeGreaterThan(0);
    });

    it('builds the outline from the document text and invents no risk matrix', () => {
      const sections = drhpRagService.getDrhpSections('PUNEPLANT');
      expect(sections.length).toBeGreaterThan(0);
      for (const s of sections) expect(text.replace(/\s+/g, ' ')).toContain(s.summary.replace(/…$/, '').trim().slice(0, 40));
      expect(drhpRagService.getForensicRiskMatrix('PUNEPLANT')).toEqual([]);
    });

    it('cites only passages of the indexed document', () => {
      const citations = drhpRagService.getGroundedCitations('PUNEPLANT', 3);
      expect(citations.length).toBeGreaterThan(0);
      for (const c of citations) expect(text.replace(/\s+/g, ' ')).toContain(c.excerpt.replace(/\.\.\.$/, '').slice(0, 60));
    });
  });

  it('refuses to analyse a symbol without a document instead of inventing one', async () => {
    await expect(analyzeDrhpFiling('JIOPLAT', 'Jio Platforms Limited')).rejects.toBeInstanceOf(DrhpDocumentRequiredError);
    const qa = await answerDrhpQuestion('JIOPLAT', 'What are the objects of the issue?');
    expect(qa.notFound).toBe(true);
  });
});
