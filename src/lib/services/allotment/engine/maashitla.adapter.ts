import { REGISTRAR_CONFIG, BASE_HEADERS } from './config';
import { AdapterHttpError, companyKey, fetchWithTimeout, manualOutcome, normalizeRecord, readJsonPayload } from './helpers';
import type { AdapterOutcome, RegistrarAdapter } from './types';

const cfg = REGISTRAR_CONFIG.maashitla;
const headers = { ...BASE_HEADERS, Accept: 'application/json', Referer: cfg.referer, Origin: cfg.origin };

/** Maashitla Securities allotment lookup (the API behind maashitla.com/allotment-status/public-issues). */
export class MaashitlaAdapter implements RegistrarAdapter {
  readonly slug = 'maashitla';

  async resolveCompanyId(companyName: string): Promise<string | null> {
    const want = companyKey(companyName);
    const payload = await readJsonPayload(await fetchWithTimeout(cfg.companyListUrl, { headers }));
    const rows = (payload as { companies?: Array<Record<string, unknown>> } | null)?.companies;
    if (!want || !Array.isArray(rows)) return null;
    const hit = rows.find((r) => {
      const name = companyKey(String(r.company_name ?? ''));
      return name && r.company_slug && (name.startsWith(want) || want.startsWith(name));
    });
    return hit ? String(hit.company_slug) : null;
  }

  async checkStatus(companyIdentifier: string, panNumber: string): Promise<AdapterOutcome> {
    try {
      const url = `${cfg.queryUrl}/${encodeURIComponent(companyIdentifier)}?${new URLSearchParams({ pan: panNumber })}`;
      return normalizeRecord(await readJsonPayload(await fetchWithTimeout(url, { headers })), cfg.fields);
    } catch (err) {
      // The page itself reads 404 as "No allotment record found".
      if (err instanceof AdapterHttpError && err.status === 404) {
        return { status: 'NOT_ALLOTTED', errorCode: 'NO_APPLICATION', sharesAllotted: 0, message: 'No application found for this PAN.' };
      }
      // The PAN is in the URL, so the error text (which may quote it) is never passed on.
      return manualOutcome(err instanceof AdapterHttpError ? err.code : 'HTTP_ERROR', 'Maashitla could not be queried.');
    }
  }
}
