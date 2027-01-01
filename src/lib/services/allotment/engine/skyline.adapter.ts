import { REGISTRAR_CONFIG, BASE_HEADERS } from './config';
import { AdapterHttpError, companyKey, cookiesOf, decodeXmlEntities, fetchWithTimeout, manualOutcome } from './helpers';
import type { AdapterOutcome, RegistrarAdapter } from './types';

const cfg = REGISTRAR_CONFIG.skyline;
const headers = { ...BASE_HEADERS, Accept: 'text/html', 'Content-Type': 'application/x-www-form-urlencoded', Referer: cfg.pageUrl, Origin: cfg.origin };

const textOf = (html: string) => decodeXmlEntities(html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ')).replace(/\s+/g, ' ').trim();
const post = (fields: Record<string, string>, cookie = '') =>
  fetchWithTimeout(cfg.searchUrl, {
    method: 'POST',
    headers: cookie ? { ...headers, Cookie: cookie } : headers,
    body: new URLSearchParams(fields).toString(),
  });

/** The page between its header and footer, where the form, messages and results are. */
function mainContent(html: string): string {
  const start = html.indexOf('id="main-content"');
  if (start < 0) throw new AdapterHttpError('MALFORMED_RESPONSE', 'Unexpected page');
  const main = html.slice(start).split('<footer')[0];
  if (/captcha/i.test(main)) throw new AdapterHttpError('CAPTCHA_OR_HTML', 'CAPTCHA shown');
  return main;
}

/** Label/value pairs from tables laid out with a header row or with one label per row. */
function labelledValues(html: string): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (const [table] of html.matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/gi)]
      .map(([tr]) => [...tr.matchAll(/<t([hd])\b[^>]*>([\s\S]*?)<\/t\1>/gi)].map((c) => ({ th: c[1].toLowerCase() === 'h', text: textOf(c[2]) })))
      .filter((r) => r.length > 0);
    const [head, ...body] = rows;
    if (!head) continue;
    const isHeaderRow =
      body.length > 0 && (head.every((c) => c.th) || (head.length > 1 && head.slice(1).every((c) => /shares|allot|appli/i.test(c.text))));
    if (isHeaderRow) for (const row of body) head.forEach((h, i) => pairs.push([h.text, row[i]?.text ?? '']));
    else for (const row of rows) if (row.length >= 2) pairs.push([row[0].text, row[1].text]);
  }
  return pairs;
}

/** The one share count given for a label, or null when it is missing, not a plain number, or contradicted. */
function shareCount(pairs: Array<[string, string]>, label: RegExp): number | null {
  const values = new Set(pairs.filter(([l]) => label.test(l) && !/amount|date|price|value|status|no\.? of appl/i.test(l)).map(([, v]) => v.replace(/,/g, '')));
  const [only] = values;
  return values.size === 1 && /^\d+$/.test(only) ? Number(only) : null;
}

/**
 * Reads a search result. The layout of a real record has not been captured yet, so only a single, plain
 * allotted figure is accepted; anything else throws and the user is sent to the registrar's page.
 */
export function parseSkylineResult(html: string): AdapterOutcome {
  const main = mainContent(html);
  const message = textOf(main.match(/class="error_message"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '');
  if (/^no record found/i.test(message)) {
    return { status: 'NOT_ALLOTTED', errorCode: 'NO_APPLICATION', sharesAllotted: 0, message: 'No application found for this PAN.' };
  }
  if (message) throw new AdapterHttpError('MALFORMED_RESPONSE', 'Registrar showed an error message');

  const pairs = labelledValues(main);
  const allotted = shareCount(pairs, /allott?ed|allotment/i);
  if (allotted === null) throw new AdapterHttpError('MALFORMED_RESPONSE', 'No clear allotted share count');
  return {
    status: allotted > 0 ? 'ALLOTTED' : 'NOT_ALLOTTED',
    sharesAllotted: allotted,
    sharesApplied: shareCount(pairs, /shares.*applied|applied.*shares/i) ?? undefined,
    message: allotted > 0 ? `${allotted} shares allotted.` : 'Not allotted.',
  };
}

/** Skyline Financial Services allotment lookup (the two-step form on skylinerta.com/ipo.php). */
export class SkylineAdapter implements RegistrarAdapter {
  readonly slug = 'skyline';

  async resolveCompanyId(companyName: string): Promise<string | null> {
    const want = companyKey(companyName);
    if (!want) return null;
    const html = await (await fetchWithTimeout(cfg.pageUrl, { headers: { ...BASE_HEADERS, Accept: 'text/html' } })).text();
    const squash = (s: string) => s.replace(/ /g, '');
    for (const [, id, label] of html.matchAll(/<option value="(\d+)"[^>]*>([^<]*)<\/option>/gi)) {
      const name = companyKey(decodeXmlEntities(label));
      // Skyline spaces some names differently ("ECO FUEL SYSTEMS" for Ecofuel Systems).
      if (name && (name.startsWith(want) || want.startsWith(name) || squash(name) === squash(want))) return id;
    }
    return null;
  }

  async checkStatus(companyIdentifier: string, panNumber: string): Promise<AdapterOutcome> {
    try {
      // 1. The company's search form, which carries a one-time token tied to the session.
      const form = await post({ company: companyIdentifier });
      const token = mainContent(await form.text()).match(/name="csrf_token"[^>]*value="([^"]+)"/)?.[1];
      if (!token) throw new AdapterHttpError('MALFORMED_RESPONSE', 'No search token');
      // 2. The search itself.
      const res = await post(
        { client_id: '', application_no: '', pan: panNumber, csrf_token: token, company: companyIdentifier, action: 'search' },
        cookiesOf(form)
      );
      return parseSkylineResult(await res.text());
    } catch (err) {
      if (err instanceof AdapterHttpError) return manualOutcome(err.code, `Skyline could not be queried (${err.message}).`);
      return manualOutcome('HTTP_ERROR', 'Skyline could not be queried.');
    }
  }
}
