import { describe, it, expect, vi, beforeEach } from 'vitest';
import { deflateRawSync, crc32 } from 'zlib';
import { extractLargestPdf, isZip } from '@/lib/services/drhp/zip';
import { effectiveOfferDocument, isLastingFailure, LASTING_FAILURE_TTL_MS, offerDocumentsFor } from '@/lib/services/drhp/pipeline';
import { downloadOfferDocument } from '@/lib/services/drhp/document.service';
import { BadRequestError } from '@/lib/services/drhp/config';
import type { SafeResponse } from '@/lib/security/safeFetch';

const mockState = vi.hoisted(() => ({
  safeGet: null as null | (() => Promise<SafeResponse>),
}));

vi.mock('@/lib/security/safeFetch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/security/safeFetch')>();
  return {
    ...actual,
    safeGet: vi.fn((...args: Parameters<typeof actual.safeGet>) =>
      mockState.safeGet ? mockState.safeGet() : actual.safeGet(...args)
    ),
  };
});

/** Builds a small ZIP (stored or deflated entries) for tests. */
function makeZip(files: Array<{ name: string; data: Buffer; deflate?: boolean }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const comp = f.deflate ? deflateRawSync(f.data) : f.data;
    const name = Buffer.from(f.name);
    const crc = crc32(f.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(f.deflate ? 8 : 0, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(f.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    const local = Buffer.concat([lh, name, comp]);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(f.deflate ? 8 : 0, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(f.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, name]));
    locals.push(local);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

describe('Offer documents published as .zip', () => {
  it('extracts the largest PDF (stored or deflated)', () => {
    const small = Buffer.from('%PDF-1.4 small');
    const big = Buffer.from('%PDF-1.7 ' + 'x'.repeat(5000));
    const zip = makeZip([
      { name: 'cover.pdf', data: small },
      { name: 'readme.txt', data: Buffer.from('hello') },
      { name: 'RHP_AJPACK.pdf', data: big, deflate: true },
    ]);
    expect(isZip(zip)).toBe(true);
    const pdf = extractLargestPdf(zip)!;
    expect(Buffer.from(pdf).toString('latin1')).toBe(big.toString('latin1'));
  });

  it('returns null when there is no PDF or the file is not a zip', () => {
    expect(extractLargestPdf(makeZip([{ name: 'a.txt', data: Buffer.from('x') }]))).toBeNull();
    expect(isZip(Buffer.from('%PDF-1.4'))).toBe(false);
    expect(extractLargestPdf(Buffer.from('PK\u0003\u0004 truncated'))).toBeNull();
  });
});

describe('RHP first, DRHP when the RHP cannot be used', () => {
  const ipo = { extra: { rhpUrl: 'https://company.example/rhp.pdf', drhpUrl: 'https://www.sebi.gov.in/d.html' } };

  it('orders candidates RHP then DRHP', () => {
    expect(offerDocumentsFor(ipo).map((c) => c.kind)).toEqual(['RHP', 'DRHP']);
  });

  it('skips a document that failed for a lasting reason, but retries network and rate-limit failures', () => {
    expect(effectiveOfferDocument(ipo, [])?.kind).toBe('RHP');
    const lasting = [{ sourceUrl: 'https://company.example/rhp.pdf', status: 'FAILED', error: 'Only offer documents hosted on sebi.gov.in can be fetched.' }];
    expect(effectiveOfferDocument(ipo, lasting)?.kind).toBe('DRHP');
    const transient = [{ sourceUrl: 'https://company.example/rhp.pdf', status: 'FAILED', error: 'fetch failed (ECONNRESET)' }];
    expect(effectiveOfferDocument(ipo, transient)?.kind).toBe('RHP');
    const rateLimited = [{ sourceUrl: 'https://company.example/rhp.pdf', status: 'FAILED', error: 'Could not download the document (HTTP 429).' }];
    expect(effectiveOfferDocument(ipo, rateLimited)?.kind).toBe('RHP');
    expect(isLastingFailure('Could not download the document (HTTP 429).')).toBe(false);
    expect(isLastingFailure('Only offer documents hosted on sebi.gov.in can be fetched.')).toBe(true);
    expect(isLastingFailure('The downloaded file is not a PDF.')).toBe(true);
    expect(isLastingFailure('This PDF has almost no extractable text (it may be a scanned image). Upload the text-based RHP/DRHP.')).toBe(true);
    expect(isLastingFailure('Gemini quota is exhausted. Try again later.')).toBe(false);
  });

  it('retries a lasting failure once it is older than the TTL', () => {
    const now = Date.now();
    const recent = [{ sourceUrl: 'https://company.example/rhp.pdf', status: 'FAILED', error: 'The downloaded file is not a PDF.', updatedAt: new Date(now - 60_000) }];
    expect(effectiveOfferDocument(ipo, recent, now)?.kind).toBe('DRHP');
    const old = [{ ...recent[0], updatedAt: new Date(now - LASTING_FAILURE_TTL_MS - 1) }];
    expect(effectiveOfferDocument(ipo, old, now)?.kind).toBe('RHP');
  });
});

describe('downloadOfferDocument hosts and blocked pages', () => {
  beforeEach(() => {
    mockState.safeGet = null;
  });

  it("accepts a company-hosted PDF and sends the site's origin as Referer", async () => {
    const pdf = Buffer.from('%PDF-1.7 rhp');
    mockState.safeGet = async () => ({ status: 200, contentType: 'application/pdf', body: pdf, finalUrl: 'https://cloudinteriors.in/Offer%20Documents/RHP.pdf' });
    const out = await downloadOfferDocument('https://cloudinteriors.in/Offer%20Documents/RHP.pdf');
    expect(Buffer.from(out.bytes).toString('latin1')).toBe(pdf.toString('latin1'));
    const { safeGet } = await import('@/lib/security/safeFetch');
    const opts = vi.mocked(safeGet).mock.calls.at(-1)![1]!;
    expect(opts.headers?.Referer).toBe('https://cloudinteriors.in/');
  });

  it('reports a bot-check interstitial instead of "No PDF link"', async () => {
    mockState.safeGet = async () => ({
      status: 200,
      contentType: 'text/html',
      body: Buffer.from('<html><script>var c=document.cookie; /incap_ses_/</script></html>'),
      finalUrl: 'https://www.bsesme.com/download/1/x.zip',
    });
    const err = await downloadOfferDocument('https://www.bsesme.com/download/1/x.zip').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toMatch(/bot check/);
  });
});

describe('downloadOfferDocument ZIP decoding error handling', () => {
  beforeEach(() => {
    mockState.safeGet = null;
  });

  it('converts malformed ZIP archive decoding errors to BadRequestError while keeping fetch errors retryable', async () => {
    const corruptZip = makeZip([{ name: 'rhp.pdf', data: Buffer.from('%PDF-1.4 ' + 'A'.repeat(200)), deflate: true }]);
    // Corrupt the deflated payload bytes at offset 30 + 'rhp.pdf'.length so inflateRawSync throws.
    corruptZip.fill(0xff, 37, 45);
    expect(() => extractLargestPdf(corruptZip)).toThrow();

    mockState.safeGet = async () => ({
      status: 200,
      contentType: 'application/zip',
      body: corruptZip,
      finalUrl: 'https://www.nseindia.com/content/rhp.zip',
    });
    const zipErr = await downloadOfferDocument('https://www.nseindia.com/content/rhp.zip').catch((e: unknown) => e);
    expect(zipErr).toBeInstanceOf(BadRequestError);
    expect((zipErr as Error).message).toBe('The downloaded .zip has no readable PDF inside.');
    expect(isLastingFailure((zipErr as Error).message)).toBe(true);

    mockState.safeGet = async () => {
      throw new Error('Request timed out');
    };
    const fetchErr = await downloadOfferDocument('https://www.nseindia.com/content/rhp.zip').catch((e: unknown) => e);
    expect(fetchErr).toBeInstanceOf(BadRequestError);
    expect((fetchErr as Error).message).toContain('Request timed out');
    expect(isLastingFailure((fetchErr as Error).message)).toBe(false);
  });
});
