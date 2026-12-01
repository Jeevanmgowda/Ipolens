import { inflateRawSync } from 'zlib';

/**
 * Minimal ZIP reader for offer documents that exchanges publish as .zip (NSE RHPs, BSE SME DRHPs):
 * returns the largest PDF inside. Reads the central directory, supports stored and deflated
 * entries, and caps the uncompressed size (zip-bomb protection).
 */

export const MAX_UNZIPPED_BYTES = 80 * 1024 * 1024;

export function isZip(buf: Uint8Array): boolean {
  return buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

export function extractLargestPdf(zip: Uint8Array): Uint8Array | null {
  const b = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  // End of central directory: signature 0x06054b50, within the last 64 KB + 22 bytes.
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) {
    if (b.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const entries = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);

  let best: { method: number; compSize: number; size: number; localOffset: number } | null = null;
  for (let n = 0; n < entries && p + 46 <= b.length; n++) {
    if (b.readUInt32LE(p) !== 0x02014b50) return null;
    const method = b.readUInt16LE(p + 10);
    const compSize = b.readUInt32LE(p + 20);
    const size = b.readUInt32LE(p + 24);
    const nameLen = b.readUInt16LE(p + 28);
    const extraLen = b.readUInt16LE(p + 30);
    const commentLen = b.readUInt16LE(p + 32);
    const localOffset = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + nameLen);
    if (/\.pdf$/i.test(name) && !name.startsWith('__MACOSX') && size <= MAX_UNZIPPED_BYTES && (method === 0 || method === 8)) {
      if (!best || size > best.size) best = { method, compSize, size, localOffset };
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (!best) return null;

  const lh = best.localOffset;
  if (lh + 30 > b.length || b.readUInt32LE(lh) !== 0x04034b50) return null;
  const dataStart = lh + 30 + b.readUInt16LE(lh + 26) + b.readUInt16LE(lh + 28);
  const data = b.subarray(dataStart, dataStart + best.compSize);
  const out = best.method === 0 ? Buffer.from(data) : inflateRawSync(data, { maxOutputLength: MAX_UNZIPPED_BYTES });
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}
