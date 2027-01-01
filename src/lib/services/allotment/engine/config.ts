import { BROWSER_UA } from '@/lib/ingestion/http';

/**
 * Registrar endpoint configuration. Endpoints, headers and response field names live here so a
 * registrar format change is a config edit, not a code change.
 *
 * These are the registrars' public web endpoints. They are undocumented, can change without
 * notice and may be protected by CAPTCHA or bot rules; direct querying is therefore disabled
 * unless REGISTRAR_DIRECT_QUERY=true, and every failure falls back to the deep link (Path B).
 * Ported from the overhaul branch (claude/ipo-lens-architecture-rag-2618b6).
 */

export const ADAPTER_TIMEOUT_MS = 8000;
export const CACHE_TTL_SECONDS = 24 * 3600;
export const LOCK_TTL_MS = 30_000;
export const BREAKER_THRESHOLD = 5;
export const BREAKER_WINDOW_SECONDS = 300;
export const MAX_ATTEMPTS = 40;
/** After this many attempts a scheduled check is repeated at most every RETRY_BACKOFF_MS, so MAX_ATTEMPTS lasts for days. */
export const FREQUENT_ATTEMPTS = 20;
export const RETRY_BACKOFF_MS = 2 * 3600 * 1000;

export const BASE_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_UA,
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'Accept-Language': 'en-US,en;q=0.9',
  'X-Requested-With': 'XMLHttpRequest',
};

/**
 * Request formats below were read from each registrar's own allotment page on 2026-12-07.
 * `automated: false` keeps a registrar on the deep link (Path B) even when direct queries are on.
 */
export const REGISTRAR_CONFIG = {
  linkintime: {
    automated: true,
    companyListUrl: 'https://in.mpms.mufg.com/Initial_Offer/IPO.aspx/GetDetails',
    /** The page asks for a one-time value, AES-encrypts it with a fixed key and sends it as `token`. */
    tokenUrl: 'https://in.mpms.mufg.com/Initial_Offer/IPO.aspx/generateToken',
    tokenKey: '8080808080808080',
    searchUrl: 'https://in.mpms.mufg.com/Initial_Offer/IPO.aspx/SearchOnPan',
    referer: 'https://in.mpms.mufg.com/Initial_Offer/public-issues.html',
    origin: 'https://in.mpms.mufg.com',
    /** SearchOnPan returns DataSet XML: <Table> rows per application, <Table1><Msg> for messages, none for no record. */
    fields: {
      allotted: ['allot', 'alloted', 'allotted', 'shares_allotted', 'alloted_shares'],
      applied: ['shares', 'applied', 'shares_applied', 'appliedqty'],
      applicationNo: ['pemndg', 'application_no', 'appno', 'applicationno'],
      dpId: ['dpclid', 'dp_id', 'dpid'],
    },
  },
  kfintech: {
    automated: true,
    /** The status page; its script bundle holds the list of issuers ({ clientId, name }). */
    pageUrl: 'https://ipostatus.kfintech.com/',
    /** GET ?type=pan with headers reqparam: <PAN>, client_id: <clientId>. 404 means no record. */
    queryUrl: 'https://0uz601ms56.execute-api.ap-south-1.amazonaws.com/prod/api/query',
    fields: {
      allotted: ['all_shares', 'allotted', 'allottedshares'],
      applied: ['app_shares', 'applied', 'appliedshares'],
      applicationNo: ['appln_no', 'applicationno'],
      dpId: ['dp_clid', 'dpid'],
    },
  },
  maashitla: {
    automated: true,
    /** Public directory of { company_name, company_slug }. */
    companyListUrl: 'https://api.maashitla.com/api/company-directory',
    /** GET /<company_slug>?pan=<PAN>. `{}` (also for an unknown slug) means no record. Read from the page's script on 2027-01-01. */
    queryUrl: 'https://z1dpqsxxrj.execute-api.ap-south-1.amazonaws.com/prod/check',
    referer: 'https://maashitla.com/',
    origin: 'https://maashitla.com',
    fields: {
      allotted: ['shares_allotted'],
      applied: ['shares_applied'],
      applicationNo: ['application_no'],
      dpId: ['dpid_client_id'],
    },
  },
  skyline: {
    automated: true,
    /** The page whose <select> lists the companies. */
    pageUrl: 'https://www.skylinerta.com/ipo.php',
    /** POST company=<id> returns the search form with a session token; posting that form returns the result page. */
    searchUrl: 'https://www.skylinerta.com/display_application.php',
    origin: 'https://www.skylinerta.com',
  },
  bigshare: {
    /** ipo.bigshareonline.com refuses automated requests (HTTP 403), so Bigshare stays on the deep link. */
    automated: false,
    companyPageUrl: 'https://ipo.bigshareonline.com/IPO_Status.html',
    companyListUrl: 'https://ipo1.bigshareonline.com/Data.aspx/FetchIpodetailsCompany',
    searchUrl: 'https://ipo1.bigshareonline.com/Data.aspx/FetchIpodetails',
    referer: 'https://ipo.bigshareonline.com/IPO_Status.html',
    fields: {
      allotted: ['alloted', 'allotted', 'alloted_shares', 'allotment'],
      applied: ['applied', 'applied_shares', 'appliedqty'],
      applicationNo: ['application_no', 'applicationno'],
      dpId: ['dpid', 'dp_id'],
    },
  },
} as const;

/** Whether IPOLENS may query this registrar automatically at all (see `automated`). */
export function isAutomatedRegistrar(slug: string): boolean {
  const cfg = (REGISTRAR_CONFIG as Record<string, { automated: boolean }>)[slug];
  return Boolean(cfg?.automated);
}
