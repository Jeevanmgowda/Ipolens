import { describe, it, expect } from 'vitest';
import { indexUploadedDocument, pagesFromText } from '@/lib/services/drhp/uploadChecklist';

const page = (heading: string, body: string) => `${heading}\n${body} ${'filler words for the page '.repeat(30)}`;

describe('uploaded prospectus index', () => {
  it('keeps the browser page breaks as real pages', () => {
    expect(pagesFromText('one\ftwo\fthree')).toEqual(['one', 'two', 'three']);
  });

  it('cuts text without page breaks into the stated number of pages', () => {
    const pages = pagesFromText('word '.repeat(3000), 5);
    expect(pages.length).toBeGreaterThanOrEqual(5);
    expect(pages.length).toBeLessThanOrEqual(6);
    expect(pages.join('')).toBe('word '.repeat(3000));
  });

  it('tags chapters and searches within them, citing the right pages', async () => {
    const text = [
      page('RED HERRING PROSPECTUS', 'ACME WIDGETS LIMITED cover page'),
      page('RISK FACTORS', 'We depend on a few customers for most of our revenue.'),
      page('OBJECTS OF THE OFFER', 'The net proceeds will repay borrowings of 120 crore.'),
      page('BASIS FOR OFFER PRICE', 'Price earnings ratio at the upper end of the price band is 24.5 times.'),
    ].join('\f');
    const index = indexUploadedDocument(text, 4);

    expect(index.outline.map((o) => o.section)).toEqual(['cover', 'risk_factors', 'objects_of_offer', 'basis_for_offer_price']);

    const pe = await index.retrieveChunks(['price earnings ratio'], { sections: ['basis_for_offer_price'], maxChunks: 3 });
    expect(pe).toHaveLength(1);
    expect(pe[0].pageStart).toBe(4);
    expect(pe[0].content).toContain('24.5 times');

    // A chapter filter keeps out passages from other chapters even when they match.
    const none = await index.retrieveChunks(['customers revenue'], { sections: ['basis_for_offer_price'], maxChunks: 3 });
    expect(none).toEqual([]);
    const risks = await index.retrieveChunks(['customers revenue'], { maxChunks: 3 });
    expect(risks[0].pageStart).toBe(2);
  });
});
