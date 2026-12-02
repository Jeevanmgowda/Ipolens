import Papa from 'papaparse';
import { SupportedBroker, HoldingItem, CsvImportResult, RowParseError } from '@/types/portfolio';
import { resolveIsinOrSymbol } from './isinResolver';

/** Hard cap on data rows per file; a demat statement is far smaller than this. */
export const MAX_CSV_ROWS = 10_000;
/** Lines scanned for the header row (exports often start with account / report preamble). */
const HEADER_SCAN_LINES = 40;
/** Errors returned in full; the count beyond this is still reported. */
const MAX_REPORTED_ERRORS = 50;

const normalizeHeader = (h: string) => h.toLowerCase().trim().replace(/[^a-z0-9]/g, '');

/**
 * Column aliases by field, matched against normalized headers. Order is priority.
 * Per-share columns are preferred; *Total columns are divided by quantity when the
 * per-share value is missing (e.g. Zerodha "Cur. val", CAS "Market Value").
 */
const COLUMNS = {
  symbol: ['instrument', 'tradingsymbol', 'symbol', 'ticker', 'nsesymbol', 'stocksymbol'],
  isin: ['isin', 'isincode', 'isinno'],
  name: ['stockname', 'companyname', 'scripname', 'securityname', 'description', 'instrumentname', 'name', 'security'],
  quantity: [
    'qty', 'quantity', 'shares', 'netqty', 'quantityavailable', 'totalbalance', 'currentbalance', 'currentbal',
    'balance', 'freebalance', 'holdingqty', 'totalqty', 'totalquantity', 'units', 'noofshares',
  ],
  avgPrice: [
    'avgcost', 'averagecost', 'avgprice', 'averageprice', 'avgbuyprice', 'averagebuyprice', 'buyavg',
    'buyprice', 'avgrate', 'buyrate', 'purchaseprice', 'costprice', 'rate', 'price',
  ],
  investedTotal: ['invested', 'investedvalue', 'investedamount', 'costvalue', 'totalcost', 'buyvalue', 'investment'],
  ltp: [
    'ltp', 'marketprice', 'currentprice', 'cmp', 'lastprice', 'closingprice', 'closeprice', 'marketrate',
    'currentrate', 'previousclosingprice', 'nav', 'marketpriceperunit',
  ],
  currentTotal: [
    'curval', 'currentvalue', 'marketvalue', 'presentvalue', 'valueatmarketprice', 'totalvalue',
    'holdingvalue', 'closingvalue', 'value',
  ],
} as const;

type Field = keyof typeof COLUMNS;

/**
 * Detect the broker format from header keys (used for labelling the import).
 */
export function detectBroker(headers: string[]): SupportedBroker {
  const set = new Set(headers.map(normalizeHeader));
  const has = (...keys: string[]) => keys.some((k) => set.has(k));

  if (has('instrument') && has('isin', 'avgcost', 'qty')) return 'zerodha';
  if (has('quantityavailable', 'quantitylongterm')) return 'zerodha'; // Zerodha Console
  if (has('stockname') || (has('shares') && has('avgprice'))) return 'groww';
  if (has('scripname', 'marketrate')) return '5paisa';
  if (has('isin') && has('balance', 'totalbalance', 'currentbal', 'freebalance', 'nsdl', 'cdsl')) return 'cas';
  return 'generic';
}

/**
 * Parses an Indian-formatted number: commas, currency symbols, "%", accounting
 * negatives "(1,234)" and unicode minus. Returns NaN for blanks and dashes.
 */
export function parseAmount(val: unknown): number {
  if (val === null || val === undefined) return NaN;
  if (typeof val === 'number') return val;
  let s = String(val).trim();
  if (!s || /^[-–—]+$/.test(s)) return NaN;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/−/g, '-').replace(/(₹|rs\.?|inr|\$|,|%|\s)/gi, '');
  const n = Number(s);
  if (!Number.isFinite(n)) return NaN;
  return negative ? -n : n;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** Finds the first line that looks like a holdings header (quantity + an identifier column). */
function findHeaderRow(lines: string[][]): number {
  const limit = Math.min(lines.length, HEADER_SCAN_LINES);
  for (let i = 0; i < limit; i++) {
    const cells = new Set(lines[i].map((c) => normalizeHeader(String(c ?? ''))));
    const hasQty = COLUMNS.quantity.some((k) => cells.has(k));
    const hasId = [...COLUMNS.symbol, ...COLUMNS.isin, ...COLUMNS.name].some((k) => cells.has(k));
    if (hasQty && hasId) return i;
  }
  return 0;
}

/** Maps each field to the column index of its highest-priority alias present in the header. */
function buildColumnIndex(headers: string[]): Partial<Record<Field, number>> {
  const positions = new Map<string, number>();
  headers.forEach((h, i) => {
    const key = normalizeHeader(h);
    if (key && !positions.has(key)) positions.set(key, i);
  });
  const index: Partial<Record<Field, number>> = {};
  for (const field of Object.keys(COLUMNS) as Field[]) {
    for (const alias of COLUMNS[field]) {
      const pos = positions.get(alias);
      if (pos !== undefined) {
        index[field] = pos;
        break;
      }
    }
  }
  return index;
}

const SUMMARY_ROW = /^(TOTAL|GRAND TOTAL|SUB ?TOTAL|NET TOTAL)\b/i;

interface Lot {
  key: string;
  symbol: string;
  isin: string;
  companyName: string;
  isIpo: boolean;
  quantity: number;
  cost: number; // quantity * avg price
  currentPrice: number;
  /** Exact row signatures already seen for this security (duplicate detection). */
  signatures: Set<string>;
}

/**
 * Main parse function for CSV/CAS uploads.
 *
 * Rows for the same security (same ISIN, or symbol when no ISIN) are merged into one
 * holding with a quantity-weighted average price, as a CAS lists one security per demat
 * account. Exact repeated rows are treated as duplicates and skipped.
 */
export function parseBrokerCsv(csvContent: string, fileName: string = 'holdings.csv'): CsvImportResult {
  const parsed = Papa.parse<string[]>(csvContent.replace(/^﻿/, ''), {
    header: false,
    skipEmptyLines: 'greedy',
  });
  const lines = parsed.data;
  const headerIdx = findHeaderRow(lines);
  const headers = (lines[headerIdx] || []).map((h) => String(h ?? '').trim());
  const broker = detectBroker(headers);
  const col = buildColumnIndex(headers);

  const errors: RowParseError[] = [];
  let errorCount = 0;
  const pushError = (rowNumber: number, rawRow: Record<string, string>, reason: string) => {
    errorCount++;
    if (errors.length < MAX_REPORTED_ERRORS) errors.push({ rowNumber, rawRow, reason });
  };

  const dataLines = lines.slice(headerIdx + 1);
  if (dataLines.length > MAX_CSV_ROWS) {
    pushError(headerIdx + 2 + MAX_CSV_ROWS, {}, `File has ${dataLines.length} rows; only the first ${MAX_CSV_ROWS} were read.`);
  }

  const lots = new Map<string, Lot>();
  let duplicateCount = 0;
  let mergedCount = 0;
  let processed = 0;

  for (let i = 0; i < Math.min(dataLines.length, MAX_CSV_ROWS); i++) {
    const cells = dataLines[i];
    const rowNum = headerIdx + i + 2; // 1-based file line number
    const cell = (f: Field) => (col[f] === undefined ? '' : String(cells[col[f]!] ?? '').trim());
    const rawRow = () => Object.fromEntries(headers.map((h, j) => [h || `col${j + 1}`, String(cells[j] ?? '')]));

    const rawSymbol = cell('symbol');
    const rawIsin = cell('isin');
    const rawName = cell('name');

    // Footer / subtotal rows and stray text lines are not holdings.
    if (SUMMARY_ROW.test(rawSymbol || rawName)) continue;
    if (!rawSymbol && !rawIsin && !rawName) {
      if (cell('quantity')) {
        processed++;
        pushError(rowNum, rawRow(), 'Row has no symbol, ISIN or company name.');
      }
      continue;
    }
    processed++;

    const quantity = parseAmount(cell('quantity'));
    if (!(quantity > 0)) {
      pushError(rowNum, rawRow(), `Invalid or non-positive quantity (${cell('quantity') || 'blank'}).`);
      continue;
    }

    let avgPrice = parseAmount(cell('avgPrice'));
    if (!(avgPrice > 0)) {
      const invested = parseAmount(cell('investedTotal'));
      avgPrice = invested > 0 ? invested / quantity : NaN;
    }
    let currentPrice = parseAmount(cell('ltp'));
    if (!(currentPrice > 0)) {
      const total = parseAmount(cell('currentTotal'));
      currentPrice = total > 0 ? total / quantity : NaN;
    }

    if (!(avgPrice > 0) && !(currentPrice > 0)) {
      pushError(rowNum, rawRow(), 'Missing both buy price and current market price.');
      continue;
    }
    if (!(avgPrice > 0)) avgPrice = currentPrice; // cost unknown (e.g. CAS): assume break-even
    if (!(currentPrice > 0)) currentPrice = avgPrice;

    const resolved = resolveIsinOrSymbol(rawIsin, rawSymbol, rawName);
    const key = resolved.isin || `SYM:${resolved.symbol}`;
    const signature = `${round4(quantity)}|${round4(avgPrice)}`;

    const existing = lots.get(key);
    if (existing) {
      if (existing.signatures.has(signature)) {
        duplicateCount++;
        continue;
      }
      existing.signatures.add(signature);
      existing.quantity += quantity;
      existing.cost += quantity * avgPrice;
      existing.currentPrice = currentPrice;
      mergedCount++;
      continue;
    }

    lots.set(key, {
      key,
      symbol: resolved.symbol,
      isin: resolved.isin,
      companyName: resolved.companyName,
      isIpo: resolved.isIpoListing,
      quantity,
      cost: quantity * avgPrice,
      currentPrice,
      signatures: new Set([signature]),
    });
  }

  const now = new Date().toISOString();
  const importedHoldings: HoldingItem[] = Array.from(lots.values()).map((lot) => {
    const quantity = round4(lot.quantity);
    const averageBuyPrice = round4(lot.cost / lot.quantity);
    const invested = lot.cost;
    const currentVal = lot.quantity * lot.currentPrice;
    const pnl = currentVal - invested;
    return {
      id: holdingKeyToId(lot.key),
      symbol: lot.symbol,
      isin: lot.isin,
      companyName: lot.companyName,
      quantity,
      averageBuyPrice,
      currentPrice: round2(lot.currentPrice),
      investedValue: round2(invested),
      currentValue: round2(currentVal),
      unrealizedPnl: round2(pnl),
      unrealizedPnlPercent: invested > 0 ? round2((pnl / invested) * 100) : 0,
      isIpoAllotment: lot.isIpo,
      importedFromBroker: broker,
      lastUpdated: now,
    };
  });

  return {
    success: importedHoldings.length > 0,
    brokerDetected: broker,
    fileName,
    totalRowsProcessed: processed,
    validHoldingsImported: importedHoldings.length,
    duplicateRowsSkipped: duplicateCount,
    mergedRowsCount: mergedCount,
    rejectedRowsCount: errorCount,
    errors,
    importedHoldings,
  };
}

/** Stable, URL-safe id for a security key; the repository scopes it per user. */
export function holdingKeyToId(key: string): string {
  return `hold_${key.replace(/[^A-Za-z0-9]/g, '_').slice(0, 40)}`;
}

/**
 * Generate sample CSV template for testing
 */
export function getSampleCsv(broker: SupportedBroker): string {
  if (broker === 'zerodha') {
    return `Instrument,ISIN,Qty.,Avg. cost,LTP,Cur. val,P&L,Net chg.
BAJAJHFL,INE377Y01014,214,70.00,128.50,27499.00,12519.00,83.57%
TATATECH,INE142M01025,30,500.00,945.00,28350.00,13350.00,89.00%
INFY,INE009A01021,50,1520.00,1890.00,94500.00,18500.00,24.34%
RELIANCE,INE002A01018,40,2450.00,2980.00,119200.00,21200.00,21.63%
SWIGGY,INE00H001014,38,390.00,480.00,18240.00,3420.00,23.08%`;
  } else if (broker === 'groww') {
    return `Stock Name,Symbol,Shares,Avg Price,Market Price,Invested,Current Value
Tata Technologies Ltd,TATATECH,30,500.00,945.00,15000,28350
Bajaj Housing Finance Ltd,BAJAJHFL,214,70.00,128.50,14980,27499
HDFC Bank Ltd,HDFCBANK,45,1480.00,1720.00,66600,77400
Eternal Ltd,ETERNAL,200,140.00,265.00,28000,53000`;
  }
  return `ISIN,Description,Total Balance,Market Price,Market Value
INE377Y01014,BAJAJ HOUSING FINANCE LIMITED,214,128.50,27499.00
INE142M01025,TATA TECHNOLOGIES LIMITED,30,945.00,28350.00
INE002A01018,RELIANCE INDUSTRIES LIMITED,40,2980.00,119200.00`;
}
