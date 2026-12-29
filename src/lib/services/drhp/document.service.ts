import crypto from 'crypto';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { BROWSER_UA } from '@/lib/ingestion/http';
import { safeGet, UnsafeUrlError, type SafeResponse } from '@/lib/security/safeFetch';
import { AiQuotaError, BadRequestError } from './config';
import { chunkPages, extractPdfPages, tagSections, type DrhpSection } from './document-parsing';
import { embedTexts } from './gemini';
import { extractLargestPdf, isZip } from './zip';

/**
 * DRHP/RHP document lifecycle: accept a PDF (upload or allow-listed URL), store page text,
 * chunk by section, embed with Gemini and persist into pgvector.
 */

export const MAX_PDF_BYTES = 60 * 1024 * 1024;

/** Runs `fn` over `items` with a few concurrent database writes instead of one round-trip at a time. */
async function inParallel<T>(items: T[], fn: (item: T) => Promise<unknown>, concurrency = 4): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    })
  );
}
export type DrhpDocument = typeof schema.drhpDocumentsTable.$inferSelect;

/**
 * Offer documents live on SEBI/exchange hosts and, for many SME IPOs, on the company's own site
 * (e.g. cloudinteriors.in/Offer Documents/RHP.pdf). Any public HTTPS host is accepted: safeGet
 * blocks private/loopback addresses on every hop, and only real PDFs (or zips of PDFs) are kept.
 */
function hostAllowed(url: URL): boolean {
  return url.protocol === 'https:';
}

/** Bot-protection interstitials (Imperva/Incapsula on bsesme.com) and exchange error pages. */
function blockedPageReason(html: string): string | null {
  if (/incap_ses_|_Incapsula_Resource|Request unsuccessful\. Incapsula/i.test(html)) {
    return 'The exchange site blocked the automated download (bot check).';
  }
  if (/error_IndiaInx|error_BSE|Page Not Found|File not found/i.test(html)) {
    return 'The exchange returned an error page instead of the document (the link may be expired).';
  }
  return null;
}

/** Downloads an offer document. SEBI filing pages embed the PDF; follow that link. */
export async function downloadOfferDocument(rawUrl: string, depth = 0): Promise<{ bytes: Uint8Array; finalUrl: string }> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BadRequestError('Invalid document URL.');
  }
  if (!hostAllowed(url)) throw new BadRequestError('Only HTTPS document links can be fetched.');

  let res: SafeResponse;
  try {
    res = await safeGet(url.toString(), {
      timeoutMs: 90_000,
      maxBytes: MAX_PDF_BYTES,
      maxRedirects: 3,
      lenientHeaders: true,
      // bseindia.com answers 404 to /downloads/ipo/*.zip unless a Referer is sent and Accept allows
      // */* (the zips are served as application/x-zip-compressed).
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/pdf,application/zip,text/html;q=0.9,*/*;q=0.8', Referer: `${url.origin}/` },
    });
  } catch (err) {
    if (err instanceof UnsafeUrlError) throw new BadRequestError(err.message);
    throw new BadRequestError(`Could not download the document (${(err as Error).message}).`);
  }
  if (res.status === 403) {
    throw new BadRequestError(`${url.hostname} refused the automated download (HTTP 403).`);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new BadRequestError(`Could not download the document (HTTP ${res.status}).`);
  }
  const finalUrl = new URL(res.finalUrl || url.toString());
  if (!hostAllowed(finalUrl)) throw new BadRequestError('The document redirected to a host that is not allowed.');

  const type = res.contentType;
  if (type.includes('html')) {
    const html = res.body.toString('utf8');
    const blocked = blockedPageReason(html);
    if (blocked) throw new BadRequestError(blocked);
    if (depth > 0) throw new BadRequestError('No PDF found at that link.');
    const match =
      /file=(https?:\/\/[^"'&\s]+\.pdf)/i.exec(html) || /(https?:\/\/[^"'\s]+\.pdf)/i.exec(html) || /src="([^"]+\.pdf)"/i.exec(html);
    if (!match) throw new BadRequestError('No PDF link was found on that page.');
    return downloadOfferDocument(new URL(match[1], finalUrl).toString(), depth + 1);
  }

  let buf: Uint8Array = new Uint8Array(res.body);
  if (buf.byteLength > MAX_PDF_BYTES) throw new BadRequestError('Document is larger than 60 MB.');
  // Exchanges often publish the RHP/DRHP as a .zip: take the PDF inside.
  if (isZip(buf)) {
    let pdf: Uint8Array | null;
    try {
      pdf = extractLargestPdf(buf);
    } catch {
      throw new BadRequestError('The downloaded .zip has no readable PDF inside.');
    }
    if (!pdf) throw new BadRequestError('The downloaded .zip has no readable PDF inside.');
    buf = pdf;
  }
  if (!(buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46)) {
    throw new BadRequestError('The downloaded file is not a PDF.');
  }
  return { bytes: buf, finalUrl: finalUrl.toString() };
}

export async function getDocument(id: string): Promise<DrhpDocument | null> {
  const rows = await getDb().select().from(schema.drhpDocumentsTable).where(eq(schema.drhpDocumentsTable.id, id)).limit(1);
  return rows[0] ?? null;
}

export interface SectionOutlineEntry {
  section: DrhpSection;
  pageStart: number;
  pageEnd: number;
  chunks: number;
}

/** The document's detected chapters with their page spans, in page order (from the chunk index). */
export async function getSectionOutline(documentId: string): Promise<SectionOutlineEntry[]> {
  const c = schema.drhpChunksTable;
  const rows = await getDb()
    .select({
      section: c.section,
      pageStart: sql<number>`min(${c.pageStart})`.mapWith(Number),
      pageEnd: sql<number>`max(${c.pageEnd})`.mapWith(Number),
      chunks: sql<number>`count(*)`.mapWith(Number),
    })
    .from(c)
    .where(eq(c.documentId, documentId))
    .groupBy(c.section)
    .orderBy(sql`min(${c.pageStart})`);
  return rows.map((r) => ({ ...r, section: r.section as DrhpSection }));
}

export async function listDocuments(filter: { symbol?: string; userId?: string }) {
  const t = schema.drhpDocumentsTable;
  const conds = [];
  if (filter.symbol) conds.push(eq(t.symbol, filter.symbol.toUpperCase()));
  if (filter.userId) conds.push(eq(t.userId, filter.userId));
  return getDb()
    .select()
    .from(t)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(t.createdAt))
    .limit(25);
}

async function setStatus(id: string, status: string, extra: Partial<DrhpDocument> = {}) {
  await getDb()
    .update(schema.drhpDocumentsTable)
    .set({ status, updatedAt: new Date(), ...extra })
    .where(eq(schema.drhpDocumentsTable.id, id));
}

/**
 * Registers a PDF and stores its page text. Identical files (same SHA-256) that are already
 * indexed are reused instead of being embedded again.
 */
export async function registerPdf(input: {
  userId: string;
  bytes: Uint8Array;
  fileName?: string | null;
  sourceUrl?: string | null;
  symbol?: string | null;
  companyName?: string | null;
}): Promise<{ document: DrhpDocument; reused: boolean }> {
  const sha256 = crypto.createHash('sha256').update(input.bytes).digest('hex');
  const db = getDb();
  const existing = await db
    .select()
    .from(schema.drhpDocumentsTable)
    // Reuse only the same owner's copy: a user's private upload is never taken over by the shared
    // (system) pipeline, and vice versa, even when the PDF is identical.
    .where(and(eq(schema.drhpDocumentsTable.sha256, sha256), eq(schema.drhpDocumentsTable.userId, input.userId)))
    .orderBy(desc(schema.drhpDocumentsTable.createdAt))
    .limit(1);
  // Same file seen before: READY documents are reused as-is; others keep their stored pages and
  // are simply re-indexed by the caller (e.g. after an AI quota error).
  if (existing[0]?.status === 'READY') return { document: existing[0], reused: true };
  if (existing[0]) return { document: existing[0], reused: false };

  let pages: string[];
  try {
    pages = await extractPdfPages(input.bytes);
  } catch {
    throw new BadRequestError('The PDF could not be read. It may be scanned, encrypted or corrupted.');
  }
  // Postgres text cannot hold NUL characters (common in PDFs extracted from .zip files), and
  // lone surrogates break UTF-8: strip both before measuring usable text or saving pages.
  const clean = (t: string) => t.replace(/\u0000/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
  const cleanedPages = pages.map(clean);
  const textChars = cleanedPages.reduce((s, p) => s + p.trim().length, 0);
  if (textChars < 2000) {
    throw new BadRequestError('This PDF has almost no extractable text (it may be a scanned image). Upload the text-based RHP/DRHP.');
  }

  const id = `drhp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const [doc] = await db
    .insert(schema.drhpDocumentsTable)
    .values({
      id,
      userId: input.userId,
      symbol: input.symbol ? input.symbol.toUpperCase() : null,
      companyName: input.companyName || null,
      sourceUrl: input.sourceUrl || null,
      fileName: input.fileName || null,
      sha256,
      pageCount: cleanedPages.length,
      status: 'QUEUED',
    })
    .returning();

  try {
    const BATCH = 100;
    const batches: number[] = [];
    for (let i = 0; i < cleanedPages.length; i += BATCH) batches.push(i);
    await inParallel(batches, (i) =>
      db.insert(schema.drhpPagesTable).values(
        cleanedPages.slice(i, i + BATCH).map((text, j) => ({ documentId: id, pageNumber: i + j + 1, text: text.slice(0, 50000) }))
      )
    );
  } catch (err) {
    // Never leave a half-registered document behind: the next run would reuse it with no pages.
    await db.delete(schema.drhpPagesTable).where(eq(schema.drhpPagesTable.documentId, id));
    await db.delete(schema.drhpDocumentsTable).where(eq(schema.drhpDocumentsTable.id, id));
    throw err;
  }
  return { document: doc, reused: false };
}

/**
 * Chunks a registered document and stores every chunk for full-text search at once, so it can be
 * analysed straight away. Embeddings are then added in small paced batches (see embedPendingChunks):
 * Gemini's free tier only allows a few embedding tokens per minute, and a full RHP is ~1,000 chunks.
 */
export async function indexDocument(id: string, opts: { embedBudget?: number } = {}): Promise<{ chunks: number; embedded: number }> {
  const db = getDb();
  await setStatus(id, 'INDEXING', { error: null });
  try {
    const pageRows = await db
      .select()
      .from(schema.drhpPagesTable)
      .where(eq(schema.drhpPagesTable.documentId, id))
      .orderBy(schema.drhpPagesTable.pageNumber);
    const tagged = tagSections(pageRows.map((p) => p.text));
    const chunks = chunkPages(tagged);
    await db.delete(schema.drhpChunksTable).where(eq(schema.drhpChunksTable.documentId, id));

    const BATCH = 200;
    const starts: number[] = [];
    for (let i = 0; i < chunks.length; i += BATCH) starts.push(i);
    await inParallel(starts, (i) =>
      db.insert(schema.drhpChunksTable).values(
        chunks.slice(i, i + BATCH).map((c) => ({
          documentId: id,
          chunkIndex: c.chunkIndex,
          pageStart: c.pageStart,
          pageEnd: c.pageEnd,
          section: c.section,
          content: c.content,
          embedding: null,
        }))
      )
    );
    await setStatus(id, 'READY', { chunkCount: chunks.length });
    const { embedded } = await embedPendingChunks(id, { maxChunks: opts.embedBudget ?? 40 });
    return { chunks: chunks.length, embedded };
  } catch (err) {
    await setStatus(id, 'FAILED', { error: (err as Error).message.slice(0, 1000) });
    throw err;
  }
}

/** Sections the 4-factor checklist reads most: embedded first. */
const EMBED_PRIORITY: DrhpSection[] = [
  'cover',
  'the_offer',
  'objects_of_offer',
  'capital_structure',
  'basis_for_offer_price',
  'risk_factors',
  'mdna',
  'our_business',
  'litigation',
  'financial_statements',
  'industry_overview',
  'management',
  'other',
];

/**
 * Adds embeddings to chunks that do not have one yet, priority sections first, in batches of 5
 * with a pause between batches. Stops quietly at the budget or on a Gemini quota error; the next
 * run continues. Never fails the document: full-text search already works without embeddings.
 */
export async function embedPendingChunks(
  id: string,
  opts: { maxChunks?: number; batchSize?: number; pauseMs?: number } = {}
): Promise<{ embedded: number; remaining: number; stoppedByQuota: boolean }> {
  const db = getDb();
  const t = schema.drhpChunksTable;
  const order = sql`array_position(${sql.raw(`ARRAY[${EMBED_PRIORITY.map((p) => `'${p}'`).join(',')}]::text[]`)}, ${t.section}::text)`;
  const pending = await db
    .select({ id: t.id, content: t.content })
    .from(t)
    .where(and(eq(t.documentId, id), isNull(t.embedding)))
    .orderBy(order, asc(t.chunkIndex))
    .limit(opts.maxChunks ?? 40);
  const batchSize = opts.batchSize ?? 5;
  let embedded = 0;
  let stoppedByQuota = false;
  for (let i = 0; i < pending.length; i += batchSize) {
    const slice = pending.slice(i, i + batchSize);
    try {
      const vectors = await embedTexts(slice.map((c) => c.content), 'RETRIEVAL_DOCUMENT');
      for (let j = 0; j < slice.length; j++) {
        await db.update(t).set({ embedding: vectors[j] }).where(eq(t.id, slice[j].id));
      }
      embedded += slice.length;
    } catch (err) {
      if (err instanceof AiQuotaError) {
        stoppedByQuota = true;
        break;
      }
      throw err;
    }
    const pause = opts.pauseMs ?? (Number(process.env.DRHP_EMBED_PAUSE_MS ?? 4000) || 0);
    if (i + batchSize < pending.length && pause > 0) await new Promise((r) => setTimeout(r, pause));
  }
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(t)
    .where(and(eq(t.documentId, id), isNull(t.embedding)));
  return { embedded, remaining: row?.n ?? 0, stoppedByQuota };
}
