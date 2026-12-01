import { describe, it, expect } from 'vitest';
import { deflateRawSync, crc32 } from 'zlib';
import { extractLargestPdf, isZip } from '@/lib/services/drhp/zip';
import { effectiveOfferDocument, isLastingFailure, offerDocumentsFor } from '@/lib/services/drhp/pipeline';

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

  it('skips a document that failed for a lasting reason, but retries network failures', () => {
    expect(effectiveOfferDocument(ipo, [])?.kind).toBe('RHP');
    const lasting = [{ sourceUrl: 'https://company.example/rhp.pdf', status: 'FAILED', error: 'Only offer documents hosted on sebi.gov.in can be fetched.' }];
    expect(effectiveOfferDocument(ipo, lasting)?.kind).toBe('DRHP');
    const transient = [{ sourceUrl: 'https://company.example/rhp.pdf', status: 'FAILED', error: 'fetch failed (ECONNRESET)' }];
    expect(effectiveOfferDocument(ipo, transient)?.kind).toBe('RHP');
    expect(isLastingFailure('The downloaded file is not a PDF.')).toBe(true);
    expect(isLastingFailure('Gemini quota is exhausted. Try again later.')).toBe(false);
  });
});
