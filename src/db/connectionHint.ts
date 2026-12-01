/**
 * Explains the usual reason a Supabase Postgres connection times out, from the URL alone.
 *
 * Supabase's direct host (db.<project>.supabase.co) is IPv6-only unless the IPv4 add-on is
 * enabled. On IPv4-only networks (common on home broadband and Windows) it fails with
 * CONNECT_TIMEOUT / ENOTFOUND. The Session pooler (aws-…pooler.supabase.com) works over IPv4.
 */
export function databaseConnectionHint(connectionString: string): string | null {
  let host = '';
  try {
    host = new URL(connectionString).hostname;
  } catch {
    const m = connectionString.match(/@([^:/?#]+)(?::\d+)?\//);
    host = m ? m[1] : '';
  }
  if (/^db\.[a-z0-9]+\.supabase\.co$/i.test(host)) {
    return (
      'DATABASE_URL points at Supabase\'s direct host, which is IPv6-only. If your network has no IPv6 ' +
      'it times out. In the Supabase dashboard open Connect, copy the "Session pooler" string ' +
      '(…@aws-0-<region>.pooler.supabase.com:5432/postgres) into DATABASE_URL, and restart. ' +
      'Also check the project is not paused.'
    );
  }
  if (/\.pooler\.supabase\.com$/i.test(host)) {
    return 'Supabase pooler unreachable: check the project is not paused and that DATABASE_URL (user postgres.<project>, password) is current.';
  }
  return null;
}
