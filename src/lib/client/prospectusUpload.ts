/**
 * Prepares a prospectus file for upload to /api/analysis.
 *
 * Vercel rejects request bodies over 4.5 MB before the route runs ("Request Entity Too Large"),
 * and a full RHP/DRHP PDF is usually far bigger. The server only uses the document's text (at
 * most MAX_DOCUMENT_CHARS), so PDFs are read in the browser with pdf.js (via unpdf) and only the
 * text is uploaded, as a plain-text file. The server already accepts text files.
 */

/** Stay safely under Vercel's 4.5 MB request-body limit, multipart overhead included. */
export const MAX_UPLOAD_BODY_BYTES = 4 * 1024 * 1024;
/** The server keeps at most this many characters of a document (DrhpTextSchema). */
export const MAX_DOCUMENT_CHARS = 2_000_000;

export interface PreparedUpload {
  /** What to send as the multipart "file" field. */
  file: File;
  /** Page count when the PDF was read in the browser. */
  pageCount: number | null;
  /** True when the text was extracted in the browser instead of sending the original file. */
  extractedInBrowser: boolean;
}

export class ProspectusUploadError extends Error {}

async function isPdfFile(file: File): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  return String.fromCharCode(...head) === '%PDF-';
}

/** Cuts text to the server's character limit and to the request-size limit (UTF-8 bytes). */
export function fitTextForUpload(text: string, maxBytes = MAX_UPLOAD_BODY_BYTES - 64 * 1024): string {
  let out = text.length > MAX_DOCUMENT_CHARS ? text.slice(0, MAX_DOCUMENT_CHARS) : text;
  const encoder = new TextEncoder();
  while (encoder.encode(out).length > maxBytes) {
    out = out.slice(0, Math.floor(out.length * 0.9));
  }
  return out;
}

function textFile(text: string, originalName: string): File {
  // Keep the original name for display; the server detects the type from the content.
  return new File([text], originalName, { type: 'text/plain' });
}

export async function prepareProspectusUpload(file: File): Promise<PreparedUpload> {
  if (await isPdfFile(file)) {
    try {
      const { extractText, getDocumentProxy } = await import('unpdf');
      const pdf = await getDocumentProxy(new Uint8Array(await file.arrayBuffer()));
      const { text, totalPages } = await extractText(pdf, { mergePages: false });
      // Pages are separated by a form feed so the server can cite real page numbers.
      const joined = (Array.isArray(text) ? text : [text]).join('\f').trim();
      if (joined.length >= 50) {
        return { file: textFile(fitTextForUpload(joined), file.name), pageCount: totalPages, extractedInBrowser: true };
      }
      // Too little text: likely a scanned PDF. Let the server say so if the file is small enough.
    } catch {
      // Fall through: a small PDF can still be sent as it is and read on the server.
    }
    if (file.size <= MAX_UPLOAD_BODY_BYTES) return { file, pageCount: null, extractedInBrowser: false };
    throw new ProspectusUploadError(
      'No readable text could be taken from this PDF. If it is a scanned document, paste the prospectus text instead.'
    );
  }

  // Text files: send as they are when small, otherwise only the part the server would keep.
  if (file.size <= MAX_UPLOAD_BODY_BYTES) return { file, pageCount: null, extractedInBrowser: false };
  return { file: textFile(fitTextForUpload(await file.text()), file.name), pageCount: null, extractedInBrowser: true };
}

/**
 * Reads an API response as JSON, turning the plain-text errors the hosting platform sends
 * (such as "Request Entity Too Large") into a readable message instead of a JSON parse error.
 */
export async function readApiJson<T = { success?: boolean; error?: string }>(res: Response): Promise<T> {
  const raw = await res.text();
  try {
    return JSON.parse(raw) as T;
  } catch {
    const message =
      res.status === 413
        ? 'This file is too large to upload. Try the Paste Text option with the prospectus text instead.'
        : res.status === 504 || res.status === 408
        ? 'The analysis took too long and the server stopped it. Please try again.'
        : `The server returned an unexpected response (HTTP ${res.status}). Please try again.`;
    return { success: false, error: message } as T;
  }
}
