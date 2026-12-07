/**
 * IPO Data Deduplication and Authenticity Filter
 * Ensures zero duplicate or synthetic/false IPO records across all data feeds.
 */

export const FALSE_OR_DEMO_SYMBOLS = new Set<string>([
  'DEMOTECH',
  'DEMOSME',
  'DEMODEBT',
  'DEMOCLOSED',
  'DEMOLISTED',
  'ZETWERK',
  'MONEYVIEW',
  'RENTOMOJO',
  'NSE',
  'MOMSBELIEF',
  'MAHACOAL',
  'CRYSTALCP',
  'WATRANRENT',
]);

/**
 * Known canonical mappings between raw feed tickers, scraped symbols, and official NSE symbols
 */
export const KNOWN_SYMBOL_ALIASES: Record<string, string[]> = {
  WATRANRENT: ['WATRANA'],
  WATRANA: ['WATRANRENT'],
  CRYSTALCP: ['CRYSTCP'],
  CRYSTCP: ['CRYSTALCP'],
  MAHACOAL: ['MAHANACOAL'],
  MAHANACOAL: ['MAHACOAL'],
  JIOPLAT: ['JPL', 'RELIANCEJIO'],
  JPL: ['JIOPLAT'],
  JIOFIN: ['JIOFINANCIAL'],
  ZINKA: ['BLACKBUCK'],
  BLACKBUCK: ['ZINKA'],
  ENVIRO: ['EIEL'],
  EIEL: ['ENVIRO'],
  SHREESIDHI: ['SHREESGI'],
  SHREESGI: ['SHREESIDHI'],
};

/**
 * Returns canonical exchange symbol for any aliased or legacy ticker
 */
export function getCanonicalSymbol(symbol?: string | null): string {
  if (!symbol) return '';
  const clean = symbol.toUpperCase().trim();
  const canonicalMap: Record<string, string> = {
    WATRANRENT: 'WATRANA',
    CRYSTALCP: 'CRYSTCP',
    MAHACOAL: 'MAHANACOAL',
    ZINKA: 'BLACKBUCK',
    ENVIRO: 'EIEL',
    SHREESGI: 'SHREESIDHI',
    // Jio Platforms is stored (and listed) as JPL; JIOPLAT is the app's old placeholder ticker.
    // Canonicalising toward JPL keeps every card and pop-up on the real stored row.
    JIOPLAT: 'JPL',
    RELIANCEJIO: 'JPL',
  };
  return canonicalMap[clean] || clean;
}

/**
 * Checks whether a given symbol is a demo, synthetic, or known false IPO.
 */
export function isFalseOrDemoSymbol(symbol?: string | null): boolean {
  if (!symbol) return false;
  const sym = symbol.toUpperCase().trim();
  if (sym.startsWith('DEMO')) return true;
  return FALSE_OR_DEMO_SYMBOLS.has(sym);
}

/**
 * Normalizes a company name by removing punctuation, spaces, and legal/offering entity suffixes.
 * Allows comparing company names across heterogeneous feeds (e.g. NSE, Upstox, IPOWatch).
 */
export function normalizeCompanyName(name?: string | null): string {
  if (!name) return '';
  return name
    .toLowerCase()
    .replace(
      /\b(limited|ltd|pvt|private|india|technologies|technology|solutions|services|holdings|holding|industries|industry|corp|corporation|inc|incorporated|ipo|issue|offering|public|shares|share|equity)\b/gi,
      ''
    )
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

/**
 * Determines whether two IPO records refer to the same underlying entity.
 * Matches on exact symbol, known alias, normalized company name, or high-confidence name containment.
 */
export function isSameIpo(
  symA?: string | null,
  nameA?: string | null,
  symB?: string | null,
  nameB?: string | null
): boolean {
  const sA = (symA || '').toUpperCase().trim();
  const sB = (symB || '').toUpperCase().trim();
  if (sA && sB) {
    if (sA === sB) return true;
    if (KNOWN_SYMBOL_ALIASES[sA]?.includes(sB) || KNOWN_SYMBOL_ALIASES[sB]?.includes(sA)) {
      return true;
    }
  }

  const nA = normalizeCompanyName(nameA);
  const nB = normalizeCompanyName(nameB);
  if (nA && nB) {
    if (nA.length >= 4 && nB.length >= 4 && nA === nB) {
      return true;
    }
    // High-confidence containment/prefix match for root corporate names (e.g. "watrana" and "watranarentals")
    if (nA.length >= 6 && nB.length >= 6 && (nA.startsWith(nB) || nB.startsWith(nA) || nA.includes(nB) || nB.includes(nA))) {
      return true;
    }
  }

  return false;
}

/**
 * Incremental O(1)-indexed matcher equivalent to `isSameIpo` without recomputing regexes per pair.
 */
export class IpoDedupeIndex {
  private bySymbol = new Map<string, number>();
  private byNormName = new Map<string, number>();
  private normNameByIdx = new Map<number, string>();
  private longNames: Array<{ idx: number; norm: string }> = [];

  findMatch(symbol?: string | null, companyName?: string | null): number {
    const cleanSym = (symbol || '').toUpperCase().trim();
    if (cleanSym) {
      const hit = this.bySymbol.get(cleanSym);
      if (hit !== undefined) return hit;
      const aliases = KNOWN_SYMBOL_ALIASES[cleanSym];
      if (aliases) {
        for (const alias of aliases) {
          const aliasHit = this.bySymbol.get(alias);
          if (aliasHit !== undefined) return aliasHit;
        }
      }
    }

    const norm = normalizeCompanyName(companyName);
    if (norm.length >= 4) {
      const exactHit = this.byNormName.get(norm);
      if (exactHit !== undefined) return exactHit;
      if (norm.length >= 6) {
        for (let i = 0; i < this.longNames.length; i++) {
          const entry = this.longNames[i];
          if (entry.norm.includes(norm) || norm.includes(entry.norm)) {
            return entry.idx;
          }
        }
      }
    }
    return -1;
  }

  add(idx: number, symbol?: string | null, companyName?: string | null): void {
    const cleanSym = (symbol || '').toUpperCase().trim();
    if (cleanSym) {
      if (!this.bySymbol.has(cleanSym)) this.bySymbol.set(cleanSym, idx);
      const aliases = KNOWN_SYMBOL_ALIASES[cleanSym];
      if (aliases) {
        for (const alias of aliases) {
          if (!this.bySymbol.has(alias)) this.bySymbol.set(alias, idx);
        }
      }
    }
    const norm = normalizeCompanyName(companyName);
    const prevNorm = this.normNameByIdx.get(idx);
    if (prevNorm !== undefined && prevNorm !== norm) {
      if (this.byNormName.get(prevNorm) === idx) {
        this.byNormName.delete(prevNorm);
      }
      if (prevNorm.length >= 6) {
        const pos = this.longNames.findIndex((e) => e.idx === idx && e.norm === prevNorm);
        if (pos !== -1) this.longNames.splice(pos, 1);
      }
      this.normNameByIdx.delete(idx);
    }
    if (norm.length >= 4) {
      this.normNameByIdx.set(idx, norm);
      if (!this.byNormName.has(norm)) {
        this.byNormName.set(norm, idx);
        if (norm.length >= 6) {
          this.longNames.push({ idx, norm });
        }
      }
    }
  }
}
