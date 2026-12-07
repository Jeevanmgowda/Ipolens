import { sql } from 'drizzle-orm';
import { getDb } from '@/db';
import { embedTexts } from './gemini';
import { AiQuotaError } from './config';
import { SECTION_LABELS, type DrhpSection } from './document-parsing';

export interface RetrievedChunk {
  id: number;
  chunkIndex: number;
  pageStart: number;
  pageEnd: number;
  section: DrhpSection;
  content: string;
  score: number;
}

interface SearchRow {
  id: number | string;
  chunk_index: number | string;
  page_start: number | string;
  page_end: number | string;
  section: string;
  content: string;
  score: number | string;
}

const STOP = new Set(
  'the and for with from that this which into such our are was were has have had its their there these those other than then also any all per not'.split(' ')
);

/** Turns a natural-language query into an OR full-text query ("any of these words"). */
export function orTsQuery(text: string): string | null {
  const words = [...new Set((text.toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((w) => !STOP.has(w)))].slice(0, 14);
  return words.length ? words.join(' | ') : null;
}

/**
 * Hybrid search inside one document: Postgres full-text rank (any query word) fused with pgvector
 * cosine similarity (only chunks that have embeddings) using Reciprocal Rank Fusion (k = 60).
 * With no query embedding it is full-text only, so analysis works before embeddings exist.
 */
export async function retrieve(
  documentId: string,
  query: string,
  opts: { k?: number; sections?: DrhpSection[]; embedding?: number[] | null; preferTables?: boolean } = {}
): Promise<RetrievedChunk[]> {
  const k = opts.k ?? 8;
  const tsq = orTsQuery(query);
  // Financial figures live in tables: weight the text rank by digit density so a statement
  // ("Revenue from operations 10,645 8,519 ...") outranks prose that merely mentions revenue.
  const rank = opts.preferTables
    ? sql`ts_rank_cd(c.fts, to_tsquery('english', ${tsq})) * (1 + 4 * length(regexp_replace(c.content, '[^0-9]', '', 'g'))::float / greatest(length(c.content), 1))`
    : sql`ts_rank_cd(c.fts, to_tsquery('english', ${tsq}))`;
  const sectionFilter = opts.sections?.length
    ? sql`and c.section = any(${sql`ARRAY[${sql.join(opts.sections.map((x) => sql`${x}`), sql`, `)}]::text[]`})`
    : sql``;
  const lexical = tsq
    ? sql`select c.id, row_number() over (order by ${rank} desc) as rank
          from drhp_chunks c
          where c.document_id = ${documentId} and c.fts @@ to_tsquery('english', ${tsq}) ${sectionFilter}
          order by ${rank} desc
          limit ${k * 4}`
    : sql`select null::int as id, null::bigint as rank where false`;
  const vec = opts.embedding ? `[${opts.embedding.join(',')}]` : null;
  const semantic = vec
    ? sql`select c.id, row_number() over (order by c.embedding <=> ${vec}::vector) as rank
          from drhp_chunks c
          where c.document_id = ${documentId} and c.embedding is not null ${sectionFilter}
          order by c.embedding <=> ${vec}::vector
          limit ${k * 4}`
    : sql`select null::int as id, null::bigint as rank where false`;
  const result = (await getDb().execute(sql`
    with lexical as (${lexical}), semantic as (${semantic}),
    fused as (
      select coalesce(s.id, l.id) as id,
             coalesce(1.0 / (60 + s.rank), 0.0) + coalesce(1.0 / (60 + l.rank), 0.0) as score
      from semantic s full outer join lexical l on s.id = l.id
    )
    select c.id, c.chunk_index, c.page_start, c.page_end, c.section, c.content, f.score::double precision as score
    from fused f join drhp_chunks c on c.id = f.id
    order by f.score desc
    limit ${k}`)) as unknown as { rows?: SearchRow[] } | SearchRow[];
  const rows: SearchRow[] = Array.isArray(result) ? result : result.rows ?? [];
  return rows.map((r) => ({
    id: Number(r.id),
    chunkIndex: Number(r.chunk_index),
    pageStart: Number(r.page_start),
    pageEnd: Number(r.page_end),
    section: r.section as DrhpSection,
    content: String(r.content),
    score: Number(r.score),
  }));
}

const embeddedDocs = new Map<string, { at: number; yes: boolean }>();

async function hasEmbeddings(documentId: string): Promise<boolean> {
  const hit = embeddedDocs.get(documentId);
  if (hit && Date.now() - hit.at < 60_000) return hit.yes;
  const result = (await getDb().execute(
    sql`select exists(select 1 from drhp_chunks where document_id = ${documentId} and embedding is not null) as yes`
  )) as unknown as { rows?: Array<{ yes: boolean }> } | Array<{ yes: boolean }>;
  const rows = Array.isArray(result) ? result : result.rows ?? [];
  const yes = Boolean(rows[0]?.yes);
  embeddedDocs.set(documentId, { at: Date.now(), yes });
  return yes;
}

/** Query embeddings when Gemini allows; null (full-text only) on quota errors. */
async function queryEmbeddings(queries: string[], timeoutMs?: number): Promise<Array<number[] | null>> {
  try {
    return await embedTexts(queries, 'RETRIEVAL_QUERY', timeoutMs);
  } catch (err) {
    if (err instanceof AiQuotaError) return queries.map(() => null);
    // A slow embedding call on an interactive query: fall back to full-text search.
    const e = err as { name?: string; message?: string };
    const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError' || /abort|timed? ?out/i.test(e?.message || '');
    if (timeoutMs && timedOut) return queries.map(() => null);
    throw err;
  }
}

/** Runs several queries and merges unique chunks in page order, for an LLM context window. */
export async function retrieveMany(
  documentId: string,
  queries: string[],
  opts: { kPerQuery?: number; sections?: DrhpSection[]; maxChunks?: number; preferTables?: boolean; embedTimeoutMs?: number } = {}
): Promise<RetrievedChunk[]> {
  // Query embeddings only help when the document has embedded chunks; otherwise skip the calls.
  const embeddings = (await hasEmbeddings(documentId))
    ? await queryEmbeddings(queries, opts.embedTimeoutMs)
    : queries.map(() => null);
  // Queries are independent: run them concurrently rather than one round-trip at a time.
  const perQuery: RetrievedChunk[][] = await Promise.all(
    queries.map(async (q, i) => {
      const hits = await retrieve(documentId, q, {
        k: opts.kPerQuery ?? 5,
        sections: opts.sections,
        embedding: embeddings[i],
        preferTables: opts.preferTables,
      });
      return [...hits].sort((a, b) => b.score - a.score);
    })
  );
  // Round-robin by rank, so every query keeps its best excerpts even under a small cap
  // (a global top-N by score can leave a whole topic, e.g. the cash-flow statement, out).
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
}

export function formatContext(chunks: RetrievedChunk[]): string {
  return chunks
    .map(
      (c) =>
        `[pages ${c.pageStart}${c.pageEnd !== c.pageStart ? `-${c.pageEnd}` : ''} | ${SECTION_LABELS[c.section]}]\n${c.content}`
    )
    .join('\n\n---\n\n');
}
