/**
 * Banner text for the IPO dashboards, built from the /api/ipos/{category} responses.
 * Returns null when the data came from the database as expected.
 */
export interface IpoCategoryResponseMeta {
  success?: boolean;
  dataWarning?: string;
}

export function ipoDataNotice(responses: Array<IpoCategoryResponseMeta | null | undefined>): string | null {
  if (responses.length > 0 && responses.every((r) => !r || r.success === false)) {
    return 'IPO feeds are unavailable right now. Check the server logs, then retry.';
  }
  const warnings = new Set(responses.map((r) => r?.dataWarning).filter(Boolean));
  if (warnings.has('database-unreachable')) {
    return "Can't reach the IPO database (check DATABASE_URL), so live NSE data is shown.";
  }
  if (warnings.has('database-empty')) {
    return 'The IPO database is empty, so live NSE data is shown. Run `npm run ingest:all` (or POST /api/scraper/sync) to load the full IPO history.';
  }
  if (warnings.has('fallback-failed')) {
    return 'No IPO data source responded (database and live NSE feed). Retry in a moment.';
  }
  return null;
}
