import { REGISTRAR_CONFIG, BASE_HEADERS } from './config';
import { AdapterHttpError, companyKey, fetchWithTimeout, manualOutcome, normalizeRecord, readJsonPayload } from './helpers';
import type { AdapterOutcome, RegistrarAdapter } from './types';

const cfg = REGISTRAR_CONFIG.kfintech;

/** Reads the issuer list ({ clientId, name }) embedded in the status page's script bundle. */
export function parseKfintechIssuers(script: string): Array<{ clientId: string; name: string }> {
  const m = script.match(/JSON\.parse\('(\[\{"clientId"[\s\S]*?\}\])'\)/);
  if (!m) return [];
  try {
    const list = JSON.parse(m[1].replace(/\\'/g, "'")) as Array<{ clientId?: unknown; name?: unknown }>;
    return list
      .filter((r) => r && r.clientId && r.name)
      .map((r) => ({ clientId: String(r.clientId), name: String(r.name) }));
  } catch {
    return [];
  }
}

/** KFin Technologies allotment lookup (the API behind ipostatus.kfintech.com). */
export class KFintechAdapter implements RegistrarAdapter {
  readonly slug = 'kfintech';

  async resolveCompanyId(companyName: string): Promise<string | null> {
    const page = await fetchWithTimeout(cfg.pageUrl, { headers: { ...BASE_HEADERS, Accept: 'text/html' } });
    const html = await page.text();
    const src = html.match(/src="\.?\/?(static\/js\/main\.[\w]+\.js)"/)?.[1];
    if (!src) return null;
    const bundle = await fetchWithTimeout(new URL(src, cfg.pageUrl).href, {
      headers: { ...BASE_HEADERS, Accept: '*/*', Referer: cfg.pageUrl },
    });
    const want = companyKey(companyName);
    for (const issuer of parseKfintechIssuers(await bundle.text())) {
      const name = companyKey(issuer.name);
      if (name && (name.startsWith(want) || want.startsWith(name))) return issuer.clientId;
    }
    return null;
  }

  async checkStatus(companyIdentifier: string, panNumber: string): Promise<AdapterOutcome> {
    try {
      const res = await fetchWithTimeout(`${cfg.queryUrl}?type=pan`, {
        headers: { ...BASE_HEADERS, Accept: 'application/json, text/plain, */*', Referer: cfg.pageUrl, reqparam: panNumber, client_id: companyIdentifier },
      });
      return normalizeRecord(await readJsonPayload(res), cfg.fields);
    } catch (err) {
      // The page itself reads 404 as "Your allotment status was not found".
      if (err instanceof AdapterHttpError && err.status === 404) {
        return { status: 'NOT_ALLOTTED', errorCode: 'NO_APPLICATION', sharesAllotted: 0, message: 'No application found for this PAN.' };
      }
      if (err instanceof AdapterHttpError) return manualOutcome(err.code, `KFintech could not be queried (${err.message}).`);
      return manualOutcome('HTTP_ERROR', 'KFintech could not be queried.');
    }
  }
}
