import { stripHtml, toNumber } from './http';
import type { IpoAnchorBook, IpoFinancialPeriod, IpoIssueObject } from '@/types/ipoProfile';

/**
 * Parsers for the long HTML sections of an InvestorGain IPO page: objects of the issue,
 * restated financials and the anchor allocation. The page is a Next.js app; long strings in its
 * data are sent as separate React Server Component text chunks and referenced as "$2b".
 */

const PUSH_RE = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;

/** Text chunks (`id:T<hexByteLength>,<text>`) of the page's RSC stream, keyed by id. */
export function extractRscTextChunks(html: string): Map<string, string> {
  let stream = '';
  for (const m of html.matchAll(PUSH_RE)) {
    try {
      stream += JSON.parse(m[1]);
    } catch {
      /* a malformed push is skipped */
    }
  }
  const chunks = new Map<string, string>();
  if (!stream) return chunks;

  // Lengths are in UTF-8 bytes, so walk the stream as bytes.
  const buf = Buffer.from(stream, 'utf8');
  const COLON = 0x3a;
  const NL = 0x0a;
  const T = 0x54;
  const COMMA = 0x2c;
  let pos = 0;
  while (pos < buf.length) {
    const colon = buf.indexOf(COLON, pos);
    if (colon < 0) break;
    const id = buf.subarray(pos, colon).toString('utf8');
    if (!/^[0-9a-f]+$/.test(id)) {
      // Not a row start: skip to the next line.
      const nl = buf.indexOf(NL, pos);
      if (nl < 0) break;
      pos = nl + 1;
      continue;
    }
    if (buf[colon + 1] === T) {
      const comma = buf.indexOf(COMMA, colon + 2);
      const len = parseInt(buf.subarray(colon + 2, comma).toString('utf8'), 16);
      if (comma < 0 || !Number.isFinite(len)) break;
      chunks.set(id, buf.subarray(comma + 1, comma + 1 + len).toString('utf8'));
      pos = comma + 1 + len;
      continue;
    }
    const nl = buf.indexOf(NL, colon);
    if (nl < 0) break;
    pos = nl + 1;
  }
  return chunks;
}

/** The HTML of a payload field: inline HTML, or the RSC chunk a "$xx" reference points to. */
export function resolveRscField(value: unknown, chunks: Map<string, string>): string | null {
  if (typeof value !== 'string' || !value) return null;
  const ref = /^\$([0-9a-f]+)$/.exec(value);
  if (ref) return chunks.get(ref[1]) ?? null;
  return value.includes('<') ? value : null;
}

const rows = (html: string): string[] => [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);
const cells = (row: string, tag = 'td'): string[] =>
  [...row.matchAll(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi'))].map((m) => stripHtml(m[1]));

/** Objects of the issue with their estimated amounts (₹ crore). Empty array when none are listed. */
export function parseIssueObjects(html: string | null): IpoIssueObject[] {
  if (!html) return [];
  const out: IpoIssueObject[] = [];
  for (const r of rows(html)) {
    const c = cells(r);
    if (c.length < 2) continue;
    // Numbered object rows; the total row has an empty first cell.
    if (!/^\d+$/.test(c[0])) continue;
    const purpose = c[1];
    if (!purpose) continue;
    out.push({ purpose, amountCr: c.length > 2 ? toNumber(c[2]) : null });
  }
  if (out.length) return out;
  // Older pages publish a plain list.
  return [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)]
    .map((m) => stripHtml(m[1]))
    .filter(Boolean)
    .map((purpose) => ({ purpose, amountCr: null }));
}

const FIN_ROWS: Array<[keyof Omit<IpoFinancialPeriod, 'periodEnded'>, RegExp]> = [
  ['assetsCr', /^assets/i],
  ['totalIncomeCr', /total income|revenue/i],
  ['patCr', /profit after tax|^pat/i],
  ['ebitdaCr', /ebitda/i],
  ['netWorthCr', /net\s*worth/i],
  ['reservesCr', /reserves/i],
  ['totalBorrowingCr', /borrowing/i],
];

/** Restated financials per period, in ₹ crore (lakh figures are converted). */
export function parseFinancials(html: string | null): IpoFinancialPeriod[] {
  if (!html) return [];
  const all = rows(html);
  const header = all.map((r) => cells(r, 'th')).find((h) => h.length > 1);
  if (!header) return [];
  const periods = header.slice(1);
  const scale = /lakh/i.test(html) && !/crore/i.test(html) ? 0.01 : 1;
  const out: IpoFinancialPeriod[] = periods.map((periodEnded) => ({
    periodEnded,
    assetsCr: null,
    totalIncomeCr: null,
    ebitdaCr: null,
    patCr: null,
    netWorthCr: null,
    reservesCr: null,
    totalBorrowingCr: null,
  }));
  for (const r of all) {
    const c = cells(r);
    if (c.length < 2) continue;
    const field = FIN_ROWS.find(([, re]) => re.test(c[0]))?.[0];
    if (!field) continue;
    c.slice(1, periods.length + 1).forEach((v, i) => {
      const n = toNumber(v);
      out[i][field] = n === null ? null : Math.round(n * scale * 100) / 100;
    });
  }
  return out.filter((p) => p.periodEnded && (p.totalIncomeCr !== null || p.patCr !== null || p.assetsCr !== null));
}

/** Anchor allocation: bid date, price, totals and the allottees. Null until it is published. */
export function parseAnchorBook(html: string | null): IpoAnchorBook | null {
  if (!html || !/anchor/i.test(html)) return null;
  const summary = new Map<string, string>();
  const anchors: IpoAnchorBook['anchors'] = [];
  for (const r of rows(html)) {
    const c = cells(r);
    if (c.length === 2) summary.set(c[0].toLowerCase(), c[1]);
    else if (c.length >= 4 && /^\d+$/.test(c[0]) && c[1]) {
      anchors.push({ name: c[1], shares: toNumber(c[2]), amountCr: toNumber(c[3]) });
    }
  }
  const intro = stripHtml(/<p[^>]*>([\s\S]*?)<\/p>/i.exec(html)?.[1] ?? '');
  const introMatch = /total of ([\d,]+) shares at a price of (?:Rs\.?|₹)\s*([\d,.]+)/i.exec(intro);
  const totalShares = introMatch ? toNumber(introMatch[1]) : null;
  const price = toNumber(summary.get('price')) ?? (introMatch ? toNumber(introMatch[2]) : null);
  const bidDateRaw = summary.get('bid date') ?? null;
  const bidDate = bidDateRaw && !Number.isNaN(Date.parse(`${bidDateRaw} UTC`)) ? new Date(`${bidDateRaw} UTC`).toISOString().slice(0, 10) : null;
  if (!anchors.length && totalShares === null) return null;
  const summed = anchors.reduce((s, a) => s + (a.amountCr ?? 0), 0);
  const amountCr =
    totalShares !== null && price !== null ? Math.round(((totalShares * price) / 1e7) * 100) / 100 : summed ? Math.round(summed * 100) / 100 : null;
  // Some pages blur every row after the first few; the totals above are still complete.
  const listComplete = !/<tr[^>]*filter:\s*blur/i.test(html);
  return { bidDate, price, totalShares, amountCr, anchors, listComplete };
}
