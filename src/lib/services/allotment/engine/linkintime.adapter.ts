import { createCipheriv } from 'crypto';
import { REGISTRAR_CONFIG, BASE_HEADERS } from './config';
import { AdapterHttpError, companyKey, fetchWithTimeout, manualOutcome, normalizeRecord, readJsonPayload } from './helpers';
import type { AdapterOutcome, RegistrarAdapter } from './types';

const cfg = REGISTRAR_CONFIG.linkintime;
const headers = { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', Referer: cfg.referer, Origin: cfg.origin };

/** Encrypts the one-time value as the page does (CryptoJS AES-128-CBC, key = iv, PKCS7, base64). */
export function encryptMufgToken(value: string): string {
  const key = Buffer.from(cfg.tokenKey, 'utf8');
  const cipher = createCipheriv('aes-128-cbc', key, key);
  return Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]).toString('base64');
}

/** Session cookies from a response, as one Cookie header value. */
function cookiesOf(res: Response): string {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return list.map((c) => c.split(';')[0]).join('; ');
}

/** MUFG Intime (formerly Link Intime) public-issue allotment lookup. */
export class LinkIntimeAdapter implements RegistrarAdapter {
  readonly slug = 'linkintime';

  async resolveCompanyId(companyName: string): Promise<string | null> {
    const res = await fetchWithTimeout(cfg.companyListUrl, { method: 'POST', headers, body: '{}' });
    const payload = await readJsonPayload(res);
    const rows = Array.isArray(payload) ? payload : [];
    const want = companyKey(companyName);
    for (const r of rows as Array<Record<string, unknown>>) {
      const name = String(r.companyname ?? r.CompanyName ?? r.company_name ?? '');
      const id = r.company_id ?? r.clientid ?? r.CompanyID ?? r.id;
      if (name && id && (companyKey(name).startsWith(want) || want.startsWith(companyKey(name)))) return String(id);
    }
    return null;
  }

  async checkStatus(companyIdentifier: string, panNumber: string): Promise<AdapterOutcome> {
    try {
      // 1. One-time value for this search, in the same session as the search.
      const tokenRes = await fetchWithTimeout(cfg.tokenUrl, { method: 'POST', headers, body: '{}' });
      const cookie = cookiesOf(tokenRes);
      const raw = await readJsonPayload(tokenRes);
      if (typeof raw !== 'string' && typeof raw !== 'number') throw new AdapterHttpError('MALFORMED_RESPONSE', 'No search token');
      // 2. The search itself.
      const res = await fetchWithTimeout(cfg.searchUrl, {
        method: 'POST',
        headers: cookie ? { ...headers, Cookie: cookie } : headers,
        body: JSON.stringify({ clientid: companyIdentifier, PAN: panNumber, IFSC: '', CHKVAL: '1', token: encryptMufgToken(String(raw)) }),
      });
      return normalizeRecord(await readJsonPayload(res), cfg.fields);
    } catch (err) {
      if (err instanceof AdapterHttpError) return manualOutcome(err.code, `MUFG Intime could not be queried (${err.message}).`);
      return manualOutcome('HTTP_ERROR', 'MUFG Intime could not be queried.');
    }
  }
}
