# IPOLENS operations runbook

How to tell whether production is healthy, where to look when it is not, and the usual fixes.
Environment variables are listed in the README (section 3).

## Health checks

| Endpoint | Use | Healthy |
| :--- | :--- | :--- |
| `GET /api/healthz` | Liveness: the process answers. No dependencies are checked. | `200 {"status":"ok"}` |
| `GET /api/readyz` | Readiness: pings Postgres (required) and Redis (optional) with a 3 s timeout. | `200`, `status` is `ok` (or `degraded` when Redis is down and the in-memory fallback is in use) |
| `GET /api/health` | Older combined probe kept for CI and existing monitors. | `200` |
| `GET /api/admin/registrar-health?days=7` | Allotment registrar success rate and latency (bearer `CRON_SECRET` or an admin session). | success rate per registrar |

Point an uptime monitor at `/api/readyz` (alert on non-200 for 2 consecutive checks) and at the home page.
Probes return states and latencies only, never hostnames, versions or error text.

## Logs and request ids

- Every request gets an `x-request-id` (kept from a well-formed incoming header, otherwise a new UUID). It is returned on the response and attached to server log lines from the routes that use `requestLogger`.
- In production, logs are JSON lines: `{ time, level, msg, requestId, route, ... }`. Filter in Vercel → Logs by `requestId` or `level:error`.
- Logs are redacted: passwords, tokens, cookies, secrets, phone numbers and PAN fields become `[redacted]`; PANs, emails, bearer tokens and connection-string passwords in text are masked.
- When a user reports a problem, ask for the time and, if possible, the `x-request-id` from the browser's network tab.
- `LOG_LEVEL=debug` temporarily for more detail; set it back to `info`.

## Scheduled jobs

Vercel's Hobby plan runs crons at most once a day, so the frequent schedules run from GitHub Actions
(`.github/workflows/scheduled-jobs.yml`), which calls the same URLs. `vercel.json` keeps two daily jobs,
which also act as a fallback.

| Path | Schedule (UTC) | Runs from | What it does |
| :--- | :--- | :--- | :--- |
| `/api/scraper/sync` | every 15 min 03:00–11:59 Mon–Fri, hourly otherwise | GitHub Actions | IPO data from InvestorGain/BSE into Supabase |
| `/api/scraper/sync` | 02:00 daily | Vercel | daily fallback sync |
| `/api/scraper/sync?mode=drhp` | every 2 h at :30 | GitHub Actions | DRHP analyst queue (daily cap `DRHP_AUTO_DAILY_LIMIT`) |
| `/api/cron/allotment` | every 30 min 02:00–18:59 | GitHub Actions | "allotment out" alerts (from 10:00 IST on the allotment date) and pending application checks |
| `/api/cron/allotment-prep` | 01:30 daily | Vercel | registrar company-id pre-resolution, listing-day P&L refresh |

All require `Authorization: Bearer $CRON_SECRET`. For the GitHub schedule, add two repository secrets
(Settings → Secrets and variables → Actions): `APP_URL` (the deployed site, e.g. `https://ipolens.example.com`)
and `CRON_SECRET` (the same value as the app's). Without them the workflow skips quietly. GitHub runs
schedules on the default branch only, may start them a few minutes late, and pauses them after 60 days
without repository activity. On Vercel Pro you can move the frequent schedules back into `vercel.json`
instead. Run a job on demand from the Actions tab (Scheduled jobs → Run workflow).

Run one by hand:

```powershell
curl.exe -H "Authorization: Bearer $env:CRON_SECRET" https://<site>/api/cron/allotment
```

## Common incidents

**Readiness 503 (database down).** Check Supabase status and the project's dashboard (paused project, connection limit, expired password). Pages degrade to "unavailable" notes; nothing needs restarting once Postgres is back. If connections are exhausted, confirm `DATABASE_URL` uses the pooler (port 6543).

**Readiness "degraded" (Redis).** The app keeps working on in-memory caches, but rate limits and allotment locks are then per instance. Check the Upstash database and `UPSTASH_REDIS_URL`.

**Gemini quota errors.** DRHP jobs back off and retry the next day; on-demand analyses show a quota message. Raise the quota or lower `DRHP_AUTO_DAILY_LIMIT`; `GEMINI_FALLBACK_MODELS` lists models tried first.

**Registrar format changed** (registrar health success rate drops, `PARSE_ERROR` codes). Users still get the deep link. Set `REGISTRAR_DIRECT_QUERY=false` until the adapter and `tests/fixtures/registrars.ts` are updated from a real response.

**Push or WhatsApp alerts not arriving.** Check `/api/user/notification-settings` flags (`pushConfigured`, `whatsappConfigured`), VAPID keys, Twilio credentials and template approval. `notification_log` records each attempt with its status and error.

**Leaked secret.** Rotate it at the provider, update Vercel environment variables, redeploy. For `PAN_ENCRYPTION_KEY`, stored PANs must be re-encrypted with the new key before the old one is removed; do not rotate it without a migration plan.

## Database migrations

Migrations live in `drizzle/` and are applied with drizzle-kit so its journal (`drizzle.__drizzle_migrations`) stays in sync:

```powershell
npx drizzle-kit migrate
```

(`DATABASE_URL` from `.env.local`.) New tables must enable row-level security with no policies and revoke `anon`/`authenticated` access, as in `0003` and `0005`.

## Backups and restore

Supabase takes daily backups on paid plans; point-in-time recovery is an add-on. Before risky migrations, take a manual backup (Dashboard → Database → Backups) or `pg_dump`:

```powershell
if (-not $env:DATABASE_URL -and (Test-Path .env.local)) {
  Get-Content .env.local | ForEach-Object {
    if ($_ -match '^\s*DATABASE_URL\s*=\s*(.+)$') {
      $env:DATABASE_URL = $Matches[1].Trim().Trim('"', "'")
    }
  }
}
if ([string]::IsNullOrWhiteSpace($env:DATABASE_URL)) {
  throw 'DATABASE_URL is missing or empty. Set it or add it to .env.local before running pg_dump.'
}
pg_dump "$env:DATABASE_URL" --format=custom --file=ipolens-$(Get-Date -Format yyyyMMdd-HHmm).dump
```

For a live restore and database cutover without losing accepted writes, stop all writers before taking the final backup (put the app in maintenance / read-only mode and pause scheduled `/api/scraper/sync` and `/api/cron/*` jobs), keep writes stopped while restoring into a new project and verifying row counts for `ipos`, `users`, `ipo_applications` and `family_pans`, switch `DATABASE_URL` and redeploy, and only then re-enable writes and crons. (If writes stayed enabled during the backup window, replay or reconcile any writes recorded after the backup timestamp before resuming live traffic.) Practise a restore once per quarter.

## Tests

| Command | What it covers |
| :--- | :--- |
| `npm test` | Vitest unit, route and service tests (in-memory PGlite database; never touches Supabase) |
| `npm run test:e2e` | Playwright smoke tests of the signed-out site (starts `next start` on 3200 after `npm run build`) |
| `npm run check:links` | Broken internal links on a running server |

CI (`.github/workflows/ci.yml`) runs all of them, plus type check, build and `npm audit`, on every push to `main` and every pull request.
