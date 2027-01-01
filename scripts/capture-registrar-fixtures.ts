/**
 * Captures real registrar responses for the allotment adapters, with personal details removed, so the
 * adapters can be checked and tested against what the registrars actually return.
 *
 * Run it on your own computer, with your own PAN, for an IPO whose allotment results are out:
 *
 *   CAPTURE_PAN=ABCDE1234F npx tsx scripts/capture-registrar-fixtures.ts linkintime "Company name as listed"
 *
 * Registrars: linkintime (MUFG Intime), kfintech, bigshare, maashitla, skyline. Run it once per registrar, ideally for a
 * PAN that was allotted, one that was not allotted, and an IPO the PAN did not apply to.
 *
 * The PAN is read from the environment, never written anywhere. Every request and response is redacted
 * (PAN, long numbers such as application numbers, DP / client ids, holder names) and saved under
 * tests/fixtures/registrars/captured/. Read the saved file before sharing it.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { LinkIntimeAdapter } from '@/lib/services/allotment/engine/linkintime.adapter';
import { KFintechAdapter } from '@/lib/services/allotment/engine/kfintech.adapter';
import { BigshareAdapter } from '@/lib/services/allotment/engine/bigshare.adapter';
import { MaashitlaAdapter } from '@/lib/services/allotment/engine/maashitla.adapter';
import { SkylineAdapter } from '@/lib/services/allotment/engine/skyline.adapter';
import type { RegistrarAdapter } from '@/lib/services/allotment/engine/types';

const ADAPTERS: Record<string, () => RegistrarAdapter> = {
  linkintime: () => new LinkIntimeAdapter(),
  kfintech: () => new KFintechAdapter(),
  bigshare: () => new BigshareAdapter(),
  maashitla: () => new MaashitlaAdapter(),
  skyline: () => new SkylineAdapter(),
};

const MAX_BODY_CHARS = 20_000;
const NAME_KEYS = 'name|applicant|applicantname|holder|holdername|firstname|first_name|investorname|investor_name';

const LABEL_WORDS = /\b(shares?|allott?ed|allotment|appli\w*|name|pan|dp\s?id|client|company|record|amount|refund|status|category|limited|session)\b/i;

/** For HTML pages: keeps the main content only, and blanks any text that is neither a label nor a number. */
function trimHtml(text: string): string {
  const start = text.indexOf('id="main-content"');
  if (start < 0) return text;
  return text
    .slice(start)
    .split('<footer')[0]
    .replace(/>([^<]+)</g, (m, t: string) => (!/[a-z]/i.test(t) || LABEL_WORDS.test(t) ? m : '>REDACTED<'));
}

/** Removes personal details from a request or response body. */
function redact(text: string, pan: string): string {
  let out = trimHtml(text);
  if (pan) out = out.replace(new RegExp(pan, 'gi'), 'ABCDE1234F');
  out = out
    // Any other PAN-shaped value.
    .replace(/\b[A-Z]{5}[0-9]{4}[A-Z]\b/g, 'ABCDE1234F')
    // NSDL DP ids / client ids (IN + 14) and long numbers (application numbers, CDSL ids, UPI refs).
    .replace(/\bIN[0-9A-Z]{14}\b/g, 'IN00000000000000')
    .replace(/\b\d{8,}\b/g, (m) => '0'.repeat(m.length))
    // Holder names in JSON ("Name":"...") and XML (<NAME>...</NAME>), not company names.
    .replace(new RegExp(`("(?:${NAME_KEYS})"\\s*:\\s*")[^"]*(")`, 'gi'), '$1REDACTED$2')
    .replace(new RegExp(`(<(${NAME_KEYS})>)[^<]*(</\\2>)`, 'gi'), '$1REDACTED$3');
  return out.length > MAX_BODY_CHARS ? `${out.slice(0, MAX_BODY_CHARS)}…[truncated]` : out;
}

interface Exchange {
  url: string;
  method: string;
  requestBody?: string;
  status?: number;
  contentType?: string | null;
  responseBody?: string;
  error?: string;
}

async function main() {
  const [registrar, company] = process.argv.slice(2);
  const pan = (process.env.CAPTURE_PAN ?? '').trim().toUpperCase();
  if (!registrar || !ADAPTERS[registrar] || !company) {
    console.error('Usage: CAPTURE_PAN=ABCDE1234F npx tsx scripts/capture-registrar-fixtures.ts <linkintime|kfintech|bigshare|maashitla|skyline> "<company name>"');
    process.exit(1);
  }
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) {
    console.error('Set CAPTURE_PAN to a valid PAN (it is only sent to the registrar and never saved).');
    process.exit(1);
  }

  // Record every registrar exchange the adapter makes.
  const exchanges: Exchange[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const ex: Exchange = {
      url: redact(url, pan),
      method: init?.method ?? 'GET',
      requestBody: typeof init?.body === 'string' ? redact(init.body, pan) : undefined,
    };
    exchanges.push(ex);
    try {
      const res = await realFetch(input, init);
      const body = await res.clone().text();
      ex.status = res.status;
      ex.contentType = res.headers.get('content-type');
      ex.responseBody = redact(body, pan);
      return res;
    } catch (err) {
      ex.error = (err as Error).message;
      throw err;
    }
  };

  const adapter = ADAPTERS[registrar]();
  const companyId = adapter.resolveCompanyId ? await adapter.resolveCompanyId(company) : null;
  console.log(`Company id for "${company}": ${companyId ?? 'not found'}`);
  const outcome = companyId ? await adapter.checkStatus(companyId, pan) : null;
  if (outcome) console.log(`Adapter outcome: ${outcome.status}${outcome.errorCode ? ` (${outcome.errorCode})` : ''}: ${redact(outcome.message, pan)}`);

  const dir = path.resolve(process.cwd(), 'tests/fixtures/registrars/captured');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${registrar}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  const record = {
    registrar,
    company,
    capturedAt: new Date().toISOString(),
    companyId,
    outcome: outcome ? { ...outcome, message: redact(outcome.message, pan) } : null,
    exchanges,
  };
  const json = JSON.stringify(record, null, 2);
  if (json.toUpperCase().includes(pan)) throw new Error('Redaction failed: the PAN is still in the capture. Nothing was saved.');
  writeFileSync(file, `${json}\n`);
  console.log(`Saved ${path.relative(process.cwd(), file)}. Read it before sharing: check that no name, PAN or account number is left.`);
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
