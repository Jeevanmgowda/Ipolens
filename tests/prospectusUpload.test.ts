import { describe, it, expect } from 'vitest';
import {
  fitTextForUpload,
  prepareProspectusUpload,
  readApiJson,
  MAX_DOCUMENT_CHARS,
  MAX_UPLOAD_BODY_BYTES,
  ProspectusUploadError,
} from '@/lib/client/prospectusUpload';

/** A minimal valid PDF with one text line per page; `padding` bytes make the file large. */
function makePdf(pages: string[], padding = 0): Uint8Array<ArrayBuffer> {
  const objects: string[] = [];
  const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  const fontId = 3 + pages.length * 2;
  pages.forEach((text, i) => {
    const content = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${4 + i * 2} 0 R >>`
    );
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  let out = '%PDF-1.4\n';
  if (padding) out += `%${'x'.repeat(padding)}\n`;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(new TextEncoder().encode(out));
}

const PAGE_TEXT = [
  'Jio Platforms Limited Red Herring Prospectus objects of the issue',
  'Risk factors: dependence on Reliance Industries for revenue and capital',
];

describe('prospectus upload preparation', () => {
  it('uploads only the text of a PDF larger than the 4.5 MB hosting limit', async () => {
    const big = new File([makePdf(PAGE_TEXT, 6 * 1024 * 1024)], 'RHP.20261125.pdf', { type: 'application/pdf' });
    expect(big.size).toBeGreaterThan(4.5 * 1024 * 1024);

    const prepared = await prepareProspectusUpload(big);
    expect(prepared.extractedInBrowser).toBe(true);
    expect(prepared.pageCount).toBe(2);
    expect(prepared.file.name).toBe('RHP.20261125.pdf');
    expect(prepared.file.size).toBeLessThan(MAX_UPLOAD_BODY_BYTES);
    const text = await prepared.file.text();
    expect(text).toContain('Red Herring Prospectus');
    expect(text).toContain('Risk factors');
    // Sent as text, so the server takes the plain-text path (no %PDF- header).
    expect(text.startsWith('%PDF-')).toBe(false);
  });

  it('refuses a large PDF with no readable text instead of sending it', async () => {
    const scanned = new File([makePdf(['', ''], 6 * 1024 * 1024)], 'scan.pdf');
    await expect(prepareProspectusUpload(scanned)).rejects.toBeInstanceOf(ProspectusUploadError);
  });

  it('sends a small text file unchanged and trims a large one', async () => {
    const small = new File(['short prospectus text '.repeat(10)], 'p.txt');
    const keep = await prepareProspectusUpload(small);
    expect(keep.file).toBe(small);
    expect(keep.extractedInBrowser).toBe(false);

    const large = new File(['a'.repeat(5 * 1024 * 1024)], 'p.txt');
    const trimmed = await prepareProspectusUpload(large);
    expect(trimmed.file.size).toBeLessThanOrEqual(MAX_DOCUMENT_CHARS);
  });

  it('keeps text within both the character and the byte limits', () => {
    expect(fitTextForUpload('x'.repeat(MAX_DOCUMENT_CHARS + 10))).toHaveLength(MAX_DOCUMENT_CHARS);
    const rupees = '₹'.repeat(1_500_000); // 3 bytes each in UTF-8
    expect(new TextEncoder().encode(fitTextForUpload(rupees)).length).toBeLessThan(MAX_UPLOAD_BODY_BYTES);
  });
});

describe('readApiJson', () => {
  it('turns the host\'s plain-text "Request Entity Too Large" into a readable error', async () => {
    const res = new Response('Request Entity Too Large', { status: 413 });
    const json = await readApiJson(res);
    expect(json.success).toBe(false);
    expect(json.error).toMatch(/too large to upload/i);
  });

  it('passes JSON responses through', async () => {
    const res = new Response(JSON.stringify({ success: true, data: { a: 1 } }), { status: 200 });
    expect(await readApiJson<{ success: boolean; data: { a: number } }>(res)).toEqual({ success: true, data: { a: 1 } });
  });
});
