import { chunkPages, tagSections, type Chunk, type DrhpSection } from './document-parsing';
import type { RetrievedChunk } from './retriever';
import type { ChunkRetriever } from './analyst.service';
import type { SectionOutlineEntry } from './document.service';

/**
 * Lets the 4-checkpoint analysis read a prospectus a user uploaded, which is not in the database:
 * the text is split into pages, tagged by chapter and chunked exactly as an indexed RHP/DRHP is,
 * then searched in memory (BM25) instead of with Postgres.
 */

/** Page separator the browser puts between PDF pages when it uploads a prospectus's text. */
export const PAGE_BREAK = '\f';

/** Approximate characters on one RHP page, for text that arrives without page breaks. */
const CHARS_PER_PAGE = 3_000;

/**
 * One string per page. Text with page breaks is split on them; otherwise it is cut into
 * `pageCount` (or ~3,000-character) pieces at word boundaries, so page numbers are approximate.
 */
export function pagesFromText(text: string, pageCount?: number | null): string[] {
  if (text.includes(PAGE_BREAK)) return text.split(PAGE_BREAK);
  const n = pageCount && pageCount > 0 ? pageCount : Math.max(1, Math.ceil(text.length / CHARS_PER_PAGE));
  const size = Math.max(500, Math.ceil(text.length / n));
  const pages: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const space = text.lastIndexOf(' ', end);
      if (space > start + size / 2) end = space;
    }
    pages.push(text.slice(start, end));
    start = end;
  }
  return pages.length ? pages : [''];
}

const tokenize = (text: string) => text.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [];

/** An uploaded document, chunked and indexed for the checklist's searches. */
export interface UploadedDocumentIndex {
  chunks: Chunk[];
  retrieveChunks: ChunkRetriever;
  outline: SectionOutlineEntry[];
}

export function indexUploadedDocument(text: string, pageCount?: number | null): UploadedDocumentIndex {
  const chunks = chunkPages(tagSections(pagesFromText(text, pageCount)));
  const termFreqs = chunks.map((c) => {
    const tf = new Map<string, number>();
    for (const t of tokenize(c.content)) tf.set(t, (tf.get(t) ?? 0) + 1);
    return tf;
  });
  const lengths = termFreqs.map((tf) => [...tf.values()].reduce((a, b) => a + b, 0));
  const avgLen = lengths.reduce((a, b) => a + b, 0) / Math.max(1, lengths.length);
  const docFreq = new Map<string, number>();
  for (const tf of termFreqs) for (const t of tf.keys()) docFreq.set(t, (docFreq.get(t) ?? 0) + 1);
  const digitShare = chunks.map((c) => (c.content.replace(/[^0-9]/g, '').length || 0) / Math.max(1, c.content.length));

  const search = (query: string, k: number, sections?: DrhpSection[], preferTables?: boolean): RetrievedChunk[] => {
    const terms = [...new Set(tokenize(query))];
    const k1 = 1.2;
    const b = 0.75;
    const scored: RetrievedChunk[] = [];
    chunks.forEach((c, i) => {
      if (sections?.length && !sections.includes(c.section)) return;
      let score = 0;
      for (const t of terms) {
        const f = termFreqs[i].get(t);
        if (!f) continue;
        const df = docFreq.get(t) ?? 0;
        const idf = Math.log(1 + (chunks.length - df + 0.5) / (df + 0.5));
        score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * lengths[i]) / Math.max(1, avgLen)));
      }
      if (score <= 0) return;
      // Financial figures live in tables: favour digit-dense chunks, as the database search does.
      if (preferTables) score *= 1 + 4 * digitShare[i];
      scored.push({ id: c.chunkIndex, chunkIndex: c.chunkIndex, pageStart: c.pageStart, pageEnd: c.pageEnd, section: c.section, content: c.content, score });
    });
    return scored.sort((a, b2) => b2.score - a.score).slice(0, k);
  };

  // Same merge as the database retrieveMany: round-robin by rank, so every query keeps its best hits.
  const retrieveChunks: ChunkRetriever = async (queries, opts) => {
    const perQuery = queries.map((q) => search(q, 5, opts.sections, opts.preferTables));
    const limit = opts.maxChunks ?? 14;
    const picked = new Map<number, RetrievedChunk>();
    const depth = Math.max(0, ...perQuery.map((h) => h.length));
    for (let rank = 0; rank < depth && picked.size < limit; rank++) {
      for (const hits of perQuery) {
        const h = hits[rank];
        if (h && !picked.has(h.id)) picked.set(h.id, h);
        if (picked.size >= limit) break;
      }
    }
    return [...picked.values()].sort((a, b) => a.pageStart - b.pageStart);
  };

  const spans = new Map<DrhpSection, SectionOutlineEntry>();
  for (const c of chunks) {
    const s = spans.get(c.section);
    if (s) {
      s.pageStart = Math.min(s.pageStart, c.pageStart);
      s.pageEnd = Math.max(s.pageEnd, c.pageEnd);
      s.chunks++;
    } else {
      spans.set(c.section, { section: c.section, pageStart: c.pageStart, pageEnd: c.pageEnd, chunks: 1 });
    }
  }
  const outline = [...spans.values()].sort((a, b) => a.pageStart - b.pageStart);
  return { chunks, retrieveChunks, outline };
}
