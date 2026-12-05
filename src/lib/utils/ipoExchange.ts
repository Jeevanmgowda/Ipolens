export type IpoExchange = 'NSE' | 'BSE';

/** The exchanges an issue lists on, read from the stored text ("BSE, NSE", "NSE SME", "BSE SME", ...). */
export function ipoExchanges(exchange: string | null | undefined): IpoExchange[] {
  const text = (exchange || '').toUpperCase();
  const out: IpoExchange[] = [];
  if (/\bNSE\b|EMERGE/.test(text)) out.push('NSE');
  if (/\bBSE\b/.test(text)) out.push('BSE');
  return out;
}

/** "NSE", "BSE", "NSE & BSE", or null when the exchange is not known. */
export function ipoExchangeLabel(exchange: string | null | undefined): string | null {
  const list = ipoExchanges(exchange);
  return list.length ? list.join(' & ') : null;
}
