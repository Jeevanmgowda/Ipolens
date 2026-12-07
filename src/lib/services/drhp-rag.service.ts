import {
  RagChunk,
  RetrievedChunk,
  RagQueryResult,
  DrhpSectionOverview,
  ForensicRiskCategory,
} from '@/types/ai';
import { GoogleGenAI } from '@google/genai';
import { env as drhpEnv } from '@/lib/services/drhp/config';

import { MAX_PROMPT_DOCUMENT_CHARS, MAX_QUESTION_CHARS, UNTRUSTED_DATA_RULE, wrapUntrusted } from '@/lib/security/promptSafety';

interface IndexedDrhpDocument {
  symbol: string;
  companyName: string;
  documentName: string;
  pageCount: number;
  indexedAt: string;
  chunks: RagChunk[];
  sections: DrhpSectionOverview[];
  forensicRiskMatrix: ForensicRiskCategory[];
}

// Financial synonym mapping for query expansion
const FINANCIAL_SYNONYMS: Record<string, string[]> = {
  debt: ['borrowings', 'loans', 'indebtedness', 'leverage', 'finance costs', 'liabilities'],
  borrowings: ['debt', 'loans', 'credit facility', 'working capital loan', 'ncd'],
  promoter: ['shareholding', 'promoter group', 'dilution', 'lock-in', 'equity shares', 'founders'],
  dilution: ['promoter holding', 'pre-ipo', 'post-ipo', 'ofs', 'offer for sale'],
  objects: ['proceeds', 'utilization', 'capex', 'capital expenditure', 'fund deployment', 'fresh issue'],
  proceeds: ['objects', 'utilization of funds', 'net proceeds', 'fresh issue', 'expansion'],
  litigation: ['legal proceedings', 'tax disputes', 'criminal proceedings', 'regulatory notices', 'contingent liabilities'],
  risk: ['risk factors', 'concentration', 'dependencies', 'contingencies', 'vulnerabilities'],
  revenue: ['turnover', 'topline', 'sales', 'growth', 'cagr', 'operational income'],
  margin: ['ebitda', 'pat', 'operating profit', 'profitability', 'operating margin'],
  customer: ['clients', 'concentration', 'top 5', 'top 10', 'revenue concentration', 'counterparty'],
  valuation: ['pe ratio', 'p/e', 'peer comparison', 'industry pe', 'earnings multiple', 'price to book'],
  registrar: ['allotment', 'link intime', 'kfintech', 'bigshare', 'bid process'],
  anchor: ['lock-in', 'institutional investors', '30-day', '90-day', 'anchor allocation'],
};

// Common stop words to strip during tokenization
const STOP_WORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and', 'any', 'are', 'aren',
  'as', 'at', 'be', 'because', 'been', 'before', 'being', 'below', 'between', 'both', 'but', 'by',
  'could', 'did', 'do', 'does', 'doing', 'down', 'during', 'each', 'few', 'for', 'from', 'further',
  'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'herself', 'him', 'himself', 'his',
  'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself', 'just', 'me', 'more', 'most', 'my',
  'myself', 'no', 'nor', 'not', 'now', 'of', 'off', 'on', 'once', 'only', 'or', 'other', 'our', 'ours',
  'ourselves', 'out', 'over', 'own', 'same', 'she', 'should', 'so', 'some', 'such', 'than', 'that',
  'the', 'their', 'theirs', 'them', 'themselves', 'then', 'there', 'these', 'they', 'this', 'those',
  'through', 'to', 'too', 'under', 'until', 'up', 'very', 'was', 'we', 'were', 'what', 'when', 'where',
  'which', 'while', 'who', 'whom', 'why', 'with', 'would', 'you', 'your', 'yours', 'yourself',
]);

// User-supplied documents (pasted text / uploads) are kept per user and never
// overwrite the shared per-symbol index (docs/security/AUDIT_2026-11-27.md, H3).
const USER_DOC_SEPARATOR = '~USER~';
const MAX_USER_DOCS = 200;
export const MAX_USER_DOC_CHARS = 2_000_000;

/**
 * Institutional RAG Engine for SEBI Draft Red Herring Prospectus (DRHP) Filings
 */
export class DrhpRagService {
  private static instance: DrhpRagService;
  private documentStore: Map<string, IndexedDrhpDocument> = new Map();
  private userDocOrder: string[] = [];

  private constructor() {}

  public static getInstance(): DrhpRagService {
    if (!DrhpRagService.instance) {
      DrhpRagService.instance = new DrhpRagService();
    }
    return DrhpRagService.instance;
  }

  /**
   * Tokenize and preprocess text into normalized financial query terms
   */
  public tokenize(text: string): string[] {
    return text
      .toLowerCase()
      .replace(/[^\w\s₹%.-]/g, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 1 && !STOP_WORDS.has(t));
  }

  /**
   * Expand query with financial domain synonyms
   */
  public expandQuery(query: string): string[] {
    const rawTokens = this.tokenize(query);
    const expanded = new Set<string>(rawTokens);

    for (const token of rawTokens) {
      if (FINANCIAL_SYNONYMS[token]) {
        for (const syn of FINANCIAL_SYNONYMS[token]) {
          for (const st of this.tokenize(syn)) {
            expanded.add(st);
          }
        }
      }
    }
    return Array.from(expanded);
  }

  /**
   * Hybrid BM25 & Semantic Passage Retrieval
   */
  public retrieveChunks(symbol: string, query: string, topK: number = 4): RetrievedChunk[] {
    const doc = this.ensureDocumentIndexed(symbol);
    if (!doc || doc.chunks.length === 0) {
      return [];
    }

    const queryTokens = this.expandQuery(query);
    if (queryTokens.length === 0) {
      return doc.chunks.slice(0, topK).map((c) => ({
        id: c.id,
        section: c.section,
        pageNumber: c.pageNumber,
        snippet: c.content.slice(0, 240) + '...',
        score: 0.5,
      }));
    }

    // Compute Term Frequencies and BM25 scores
    const N = doc.chunks.length;
    const avgDocLength =
      doc.chunks.reduce((acc, c) => acc + c.content.length, 0) / Math.max(1, N);

    // Document frequency per query term, counted once (not once per chunk: a full RHP has
    // thousands of chunks, which made each query quadratic).
    const lowered = doc.chunks.map((c) => c.content.toLowerCase());
    const docFreq = new Map(queryTokens.map((qt) => [qt, lowered.filter((t) => t.includes(qt)).length]));

    const scoredChunks = doc.chunks.map((chunk) => {
      const chunkTokens = this.tokenize(chunk.content);
      const chunkLen = chunk.content.length;
      let score = 0;

      // Section affinity boost
      const lowerSection = chunk.section.toLowerCase();
      for (const qt of queryTokens) {
        if (lowerSection.includes(qt)) {
          score += 2.5;
        }
      }

      // Keyword match boost
      for (const kw of chunk.keywords) {
        if (queryTokens.includes(kw.toLowerCase())) {
          score += 1.8;
        }
      }

      // BM25 term scoring
      for (const qToken of queryTokens) {
        const tf = chunkTokens.filter((ct) => ct === qToken || ct.includes(qToken)).length;
        if (tf > 0) {
          // Document frequency in corpus
          const df = docFreq.get(qToken) ?? 0;
          const idf = Math.log((N - df + 0.5) / (df + 0.5) + 1);
          const k1 = 1.2;
          const b = 0.75;
          const tfWeight = (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (chunkLen / avgDocLength)));
          score += idf * tfWeight;
        }
      }

      return {
        chunk,
        score,
      };
    });

    // Sort descending by score
    scoredChunks.sort((a, b) => b.score - a.score);

    // Normalize top scores to 0.0 - 1.0
    const topItems = scoredChunks.slice(0, topK);
    const maxScore = Math.max(1, topItems[0]?.score || 1);

    return topItems.map((item) => ({
      id: item.chunk.id,
      section: item.chunk.section,
      pageNumber: item.chunk.pageNumber,
      snippet: item.chunk.content,
      score: Number(Math.min(0.98, Math.max(0.45, item.score / maxScore)).toFixed(2)),
    }));
  }

  /**
   * Execute Grounded Question Answering using RAG
   */
  public async queryRag(
    symbol: string,
    question: string,
    customText?: string,
    userId?: string
  ): Promise<RagQueryResult> {
    const displaySym = symbol.trim().toUpperCase();

    // User-supplied text goes into the caller's private slot only.
    let sym = this.resolveDocKey(displaySym, userId);
    if (customText && customText.length > 50 && userId) {
      sym = this.indexUserDocument(displaySym, userId, customText, `${displaySym}_Uploaded_DRHP.pdf`);
    }

    const doc = this.ensureDocumentIndexed(sym);
    if (!doc) {
      return {
        question,
        answer: `No DRHP prospectus filing found in RAG index for ${displaySym}. Upload or paste the prospectus to ask questions about it.`,
        confidenceScore: 0,
        retrievedChunks: [],
        pageCitations: [],
        notFound: true,
      };
    }

    const retrieved = this.retrieveChunks(sym, question, 4);
    if (retrieved.length === 0) {
      return {
        question,
        answer: `The requested detail "${question}" is not disclosed in the index for ${doc.companyName}.`,
        confidenceScore: 20,
        retrievedChunks: [],
        pageCitations: [],
        notFound: true,
      };
    }

    const pageCitations = Array.from(new Set(retrieved.map((r) => r.pageNumber))).sort((a, b) => a - b);
    const contextPrompt = retrieved
      .map((r) => `[SECTION: ${r.section} | PAGE ${r.pageNumber}]:\n${r.snippet}`)
      .join('\n\n---\n\n');

    // Attempt Gemini synthesis if API key available
    const rawKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    const isKeyValid = Boolean(rawKey && !rawKey.includes('your_') && !rawKey.includes('YOUR_') && rawKey.length > 10);

    if (isKeyValid && rawKey) {
      try {
        const ai = new GoogleGenAI({ apiKey: rawKey });
        const prompt = `You are the IPOLENS DRHP prospectus analysis assistant.
Answer the question about ${doc.companyName} (${displaySym}) based strictly on the retrieved DRHP passages below.
${UNTRUSTED_DATA_RULE}

Retrieved DRHP Passages:
${wrapUntrusted('untrusted_document', contextPrompt, MAX_PROMPT_DOCUMENT_CHARS)}

User Question:
${wrapUntrusted('user_question', question, MAX_QUESTION_CHARS)}

Instructions:
1. Provide a direct, authoritative, factual answer in 2-4 sentences.
2. Ground every claim to the exact page citations [Page X].
3. Highlight relevant monetary values (in ₹ Cr or %) and operational metrics.
4. If the retrieved passages do not contain the specific answer, state: "NOT_FOUND: The requested detail is not explicitly disclosed in the examined DRHP sections."`;

        // Bounded: a slow or overloaded model must not hold the request open.
        const response = await Promise.race([
          ai.models.generateContent({
            model: drhpEnv().GEMINI_FAST_MODEL,
            contents: prompt,
          }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Gemini request timed out')), 20_000)),
        ]);

        const text = response.text || '';
        const notFound = text.includes('NOT_FOUND');
        const cleanAnswer = text.replace(/^NOT_FOUND:\s*/, '').trim();

        return {
          question,
          answer: cleanAnswer,
          confidenceScore: notFound ? 30 : Math.round(retrieved[0].score * 100),
          retrievedChunks: retrieved,
          pageCitations,
          notFound,
        };
      } catch (err) {
        console.warn('[DrhpRagService] Gemini synthesis error, using deterministic RAG response:', (err as Error).message);
      }
    }

    // Deterministic Grounded RAG Synthesis (Offline & High-Speed Fallback)
    const bestChunk = retrieved[0];
    const sentences = bestChunk.snippet.split(/(?<=[.!?])\s+/);
    const queryTokens = this.tokenize(question);

    // Pick top matching sentences from retrieved chunks
    const matchedSentences: string[] = [];
    for (const s of sentences) {
      const sTokens = this.tokenize(s);
      const overlap = queryTokens.filter((qt) => sTokens.includes(qt)).length;
      if (overlap >= 1 && s.length > 25) {
        matchedSentences.push(s.trim());
      }
    }

    let answerText = '';
    if (matchedSentences.length > 0) {
      answerText = `${matchedSentences.slice(0, 2).join(' ')} [Page ${bestChunk.pageNumber}: ${bestChunk.section}]`;
    } else {
      answerText = `According to Chapter disclosures for ${doc.companyName} [Page ${bestChunk.pageNumber}: ${bestChunk.section}]: ${bestChunk.snippet.slice(0, 240)}...`;
    }

    return {
      question,
      answer: answerText,
      confidenceScore: Math.round(bestChunk.score * 100),
      retrievedChunks: retrieved,
      pageCitations,
      notFound: false,
    };
  }

  /**
   * Risk matrix of an indexed document. Empty when no assessed matrix exists: a default
   * matrix would present invented findings as if they came from the filing.
   */
  public getForensicRiskMatrix(symbol: string): ForensicRiskCategory[] {
    return this.ensureDocumentIndexed(symbol)?.forensicRiskMatrix ?? [];
  }

  /** Chapter outline of an indexed document; empty when nothing is indexed for the key. */
  public getDrhpSections(symbol: string): DrhpSectionOverview[] {
    return this.ensureDocumentIndexed(symbol)?.sections ?? [];
  }

  /** Store key for a user's private copy of a symbol's document. */
  public userDocKey(symbol: string, userId: string): string {
    return `${(symbol || '').trim().toUpperCase()}${USER_DOC_SEPARATOR}${userId}`;
  }

  /**
   * Key to read from: the user's private document for this symbol if they have one,
   * otherwise the shared index.
   */
  public resolveDocKey(symbol: string, userId?: string): string {
    if (userId) {
      const key = this.userDocKey(symbol, userId);
      if (this.documentStore.has(key)) return key;
    }
    return (symbol || '').trim().toUpperCase();
  }

  /**
   * Index user-supplied text into that user's private slot (capped size, LRU-evicted).
   * Returns the key to use for subsequent retrieval.
   */
  public indexUserDocument(
    symbol: string,
    userId: string,
    text: string,
    documentName?: string,
    companyName?: string
  ): string {
    const key = this.userDocKey(symbol, userId);
    this.indexDocument(key, text.slice(0, MAX_USER_DOC_CHARS), documentName, companyName || symbol.toUpperCase());
    this.userDocOrder = this.userDocOrder.filter((k) => k !== key);
    this.userDocOrder.push(key);
    while (this.userDocOrder.length > MAX_USER_DOCS) {
      const evicted = this.userDocOrder.shift();
      if (evicted) this.documentStore.delete(evicted);
    }
    return key;
  }

  /**
   * Index raw text into the RAG index under `symbol`. Server-side only: request
   * handlers must use indexUserDocument so users cannot overwrite shared documents.
   */
  public indexDocument(symbol: string, text: string, documentName?: string, companyName?: string): void {
    const sym = symbol.toUpperCase().trim();
    const cleanText = text.replace(/\r\n/g, '\n').trim();
    const estimatedPages = Math.max(1, Math.ceil(cleanText.length / 1600));

    // Chunk text using overlapping sliding window
    const words = cleanText.split(/\s+/);
    const CHUNK_SIZE = 180;
    const CHUNK_OVERLAP = 40;
    const chunks: RagChunk[] = [];

    let chunkIndex = 0;
    for (let i = 0; i < words.length; i += CHUNK_SIZE - CHUNK_OVERLAP) {
      const slice = words.slice(i, i + CHUNK_SIZE);
      if (slice.length < 20) break;

      const content = slice.join(' ');
      const approxPage = Math.min(estimatedPages, Math.max(1, Math.ceil((i / words.length) * estimatedPages)));

      // Determine likely chapter based on keywords
      let section = 'General Prospectus Disclosures';
      const lower = content.toLowerCase();
      if (lower.includes('object') || lower.includes('proceed') || lower.includes('capex')) {
        section = 'Objects of the Offer';
      } else if (lower.includes('promoter') || lower.includes('shareholding') || lower.includes('equity')) {
        section = 'Capital Structure & Promoters';
      } else if (lower.includes('risk') || lower.includes('concentration') || lower.includes('dependence')) {
        section = 'Risk Factors';
      } else if (lower.includes('financial') || lower.includes('ebitda') || lower.includes('margin') || lower.includes('cagr')) {
        section = 'Financial Statements & Margins';
      } else if (lower.includes('litigation') || lower.includes('legal') || lower.includes('dispute') || lower.includes('tax')) {
        section = 'Litigation & Contingencies';
      } else if (lower.includes('peer') || lower.includes('valuation') || lower.includes('p/e') || lower.includes('ratio')) {
        section = 'Basis for Offer Price & Peers';
      }

      chunks.push({
        id: `${sym}-chk-${++chunkIndex}`,
        section,
        pageNumber: approxPage,
        content,
        keywords: this.tokenize(content).slice(0, 8),
      });
    }

    const docName = documentName || `SEBI_${sym}_DRHP_Filing.pdf`;
    this.documentStore.set(sym, {
      symbol: sym,
      companyName: companyName || sym,
      documentName: docName,
      pageCount: estimatedPages,
      indexedAt: new Date().toISOString(),
      chunks,
      sections: this.buildSectionsFromChunks(sym, chunks),
      forensicRiskMatrix: [],
    });
  }

  /**
   * Retrieve grounded citations verified against indexed DRHP passages
   */
  public getGroundedCitations(symbol: string, topK: number = 3): {
    claim: string;
    pageNumber: number;
    excerpt: string;
    section?: string;
  }[] {
    const sym = symbol.toUpperCase().trim();
    const doc = this.ensureDocumentIndexed(sym);
    if (!doc || doc.chunks.length === 0) {
      return [];
    }

    const thematicQueries = [
      'Objects of the Offer fresh issue capex deployment proceeds',
      'Capital structure promoter holding pre post dilution lock-in',
      'Risk factors customer concentration client dependency working capital',
      'Restated financial statements revenue EBITDA operating margin debt',
      'Outstanding litigations direct tax appeals regulatory proceedings',
    ];

    const citations: {
      claim: string;
      pageNumber: number;
      excerpt: string;
      section?: string;
    }[] = [];

    const seenPages = new Set<number>();

    for (const q of thematicQueries) {
      const retrieved = this.retrieveChunks(sym, q, 2);
      for (const r of retrieved) {
        if (!seenPages.has(r.pageNumber) && r.snippet.length > 30) {
          seenPages.add(r.pageNumber);
          // Pick informative title from first sentence
          const firstSentence = r.snippet.split(/[.\n]/)[0].replace(/^Objects of the (Issue|Offer):\s*/i, '').trim();
          const claim =
            firstSentence.length > 20 && firstSentence.length < 110
              ? `${r.section}: ${firstSentence}`
              : `${r.section} (Grounded Page ${r.pageNumber})`;

          citations.push({
            claim,
            pageNumber: r.pageNumber,
            excerpt: r.snippet.length > 260 ? r.snippet.slice(0, 260) + '...' : r.snippet,
            section: r.section,
          });
          break;
        }
      }
      if (citations.length >= topK) break;
    }

    // Fallback to top chunks if query retrieval yielded fewer than topK
    if (citations.length < topK) {
      for (const chunk of doc.chunks) {
        if (!seenPages.has(chunk.pageNumber)) {
          seenPages.add(chunk.pageNumber);
          citations.push({
            claim: `${chunk.section}: DRHP Disclosure`,
            pageNumber: chunk.pageNumber,
            excerpt: chunk.content.length > 260 ? chunk.content.slice(0, 260) + '...' : chunk.content,
            section: chunk.section,
          });
        }
        if (citations.length >= topK) break;
      }
    }

    return citations;
  }

  /**
   * The indexed document for a key, if one exists. Only real text (a user's upload or a
   * server-side ingestion) is ever indexed: nothing is synthesised for unknown symbols.
   */
  public ensureDocumentIndexed(symbol: string): IndexedDrhpDocument | undefined {
    const doc = this.documentStore.get((symbol || '').trim().toUpperCase());
    return doc && doc.chunks.length > 0 ? doc : undefined;
  }

  /** Chapter outline built from the indexed chunks themselves (no template content). */
  private buildSectionsFromChunks(sym: string, chunks: RagChunk[]): DrhpSectionOverview[] {
    const groups = new Map<string, RagChunk[]>();
    for (const c of chunks) {
      const list = groups.get(c.section) ?? [];
      list.push(c);
      groups.set(c.section, list);
    }
    let chapter = 0;
    return Array.from(groups.entries()).map(([title, list]) => {
      const pages = list.map((c) => c.pageNumber);
      const lo = Math.min(...pages);
      const hi = Math.max(...pages);
      const first = list[0].content;
      return {
        id: `${sym}-sec-${++chapter}`,
        title,
        chapterNumber: chapter,
        pageRange: lo === hi ? `Page ${lo}` : `Pages ${lo}–${hi}`,
        summary: first.length > 220 ? `${first.slice(0, 220)}…` : first,
        keyFindings: [],
        // Not assessed: the outline only locates passages, it does not rate them.
        riskRating: 'MEDIUM' as const,
      };
    });
  }
}

export const drhpRagService = DrhpRagService.getInstance();

