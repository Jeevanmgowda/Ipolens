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
- In production, logs are JSON lines: `{ time, level, msg, requestId, route, ... }`. Filter in Render → ipolens → Logs by `requestId` or `level:error`.
- Logs are redacted: passwords, tokens, cookies, secrets, phone numbers and PAN fields become `[redacted]`; PANs, emails, bearer tokens and connection-string passwords in text are masked.
- When a user reports a problem, ask for the time and, if possible, the `x-request-id` from the browser's network tab.
- `LOG_LEVEL=debug` temporarily for more detail; set it back to `info`.

## Error tracking

Set `SENTRY_DSN` to a DSN from Sentry or a self-hosted compatible server (GlitchTip, Bugsink) and redeploy. Every `error` log line, every error Next.js catches and every uncaught browser error is then sent there, already redacted, with the request id as a tag. Each distinct error is sent once a minute and at most 30 a minute per instance. Without the variable, filter the logs by `level:error`.

## Feature flags

`FEATURE_FLAGS="two_factor_setup=25%,ai_analysis=off"` (then redeploy; Render applies variables on deployment):

| Flag | Off means |
| :--- | :--- |
| `two_factor_setup` | Nobody new can turn two-factor on. Accounts that use it are still asked for a code. |
| `ai_analysis` | No paid AI calls: on-demand analysis answers 503 and the scheduled DRHP queue is skipped. |

## Scheduled jobs

GitHub Actions (`.github/workflows/scheduled-jobs.yml`) calls the site's job URLs on the schedules below. The site's
address is `APP_URL` at the top of that file. Each run first wakes the site, because a free Render service sleeps
after 15 idle minutes.

| Path | Schedule (UTC) | Runs from | What it does |
| :--- | :--- | :--- | :--- |
| `/api/scraper/sync` | every 15 min 03:00–11:59 Mon–Fri, hourly otherwise | GitHub Actions | IPO data from InvestorGain/BSE into Supabase |
| `/api/scraper/sync?mode=drhp` | every 2 h at :30 | GitHub Actions | DRHP analyst queue (daily cap `DRHP_AUTO_DAILY_LIMIT`) |
| `/api/cron/allotment` | every 15 min 04:00–17:45 (Supabase); every 30 min 02:00–18:59 as a backup (GitHub, which skips most runs) | Supabase `pg_cron`, GitHub Actions | "allotment out" alerts (from 10:00 IST on the allotment date), saved-PAN look-ups for users who opted in, and pending application checks |
| `/api/cron/allotment-prep` | 01:45 daily | GitHub Actions | registrar company-id pre-resolution, listing-day P&L refresh, removal of expired sessions |

All require `Authorization: Bearer $CRON_SECRET`. GitHub needs the repository secret `CRON_SECRET` (Settings → Secrets
and variables → Actions) with the same value as the app's; without it the workflow skips quietly. GitHub runs schedules
on the default branch only, can start them late or skip some, and pauses them after 60 days without repository activity.
Run a job on demand from the Actions tab (Scheduled jobs → Run workflow).

### Keeping the free site awake

A free Render service sleeps after 15 idle minutes, and visitors get a 502 until it has started. The production
database (Supabase, extensions `pg_cron` and `pg_net`) therefore requests `/api/healthz` every 10 minutes from 01:00 to
17:50 UTC (06:30 to 23:20 IST). Waking usually takes about 20 seconds, but Render sometimes answers 502 for up to
20 minutes first, so the schedule starts well before the day does. At night the site may sleep, because all free services in the Render workspace share
750 running hours a month: this schedule uses about 530. On a paid plan, remove it.

```sql
-- see it and its last results
select jobname, schedule, active from cron.job;
select status, start_time from cron.job_run_details order by start_time desc limit 5;
-- recreate it (e.g. in a restored database, or with another address)
select cron.schedule('keep-site-awake', '*/10 1-17 * * *',
  $$select net.http_get(url := 'https://ipolens.onrender.com/api/healthz', timeout_milliseconds := 60000)$$);
-- stop it
select cron.unschedule('keep-site-awake');
```

`scripts/slim-build.mjs` runs after each build on Render and removes files the running app does not need, so that a
sleeping service has less to load when it wakes.

### Checking allotments on time

GitHub starts only two or three of the 34 allotment runs scheduled each day, so the database calls the job as well.
Both may run: alerts go out once and a PAN is never looked up twice at the same time. This needs the same extensions as
the keep-awake job and the `CRON_SECRET` in Supabase Vault (Project Settings → Vault, or the first statement below).
Run it in the SQL editor of the production project:

```sql
-- store the secret once (same value as CRON_SECRET in Render); never write it into the schedule itself
select vault.create_secret('<CRON_SECRET>', 'ipolens_cron_secret');
-- every 15 minutes, 09:30 to 23:15 IST
select cron.schedule('allotment-cycle', '*/15 4-17 * * *', $$
  select net.http_get(
    url := 'https://ipolens.onrender.com/api/cron/allotment',
    headers := jsonb_build_object('Authorization', 'Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name = 'ipolens_cron_secret')),
    timeout_milliseconds := 300000)
$$);
-- see the latest answers
select status_code, left(content, 200) as answer, error_msg, created from net._http_response order by created desc limit 5;
-- stop it
select cron.unschedule('allotment-cycle');
```

`"directQueryEnabled":false` in the answer means `REGISTRAR_DIRECT_QUERY` is not `true`, so only alerts are sent and no
PAN is looked up. After rotating `CRON_SECRET`, update the Vault secret too.

### Running a job by hand


```powershell
curl.exe -H "Authorization: Bearer $env:CRON_SECRET" https://<site>/api/cron/allotment
```

## Common incidents

**Readiness 503 (database down).** Check Supabase status and the project's dashboard (paused project, connection limit, expired password). Pages degrade to "unavailable" notes; nothing needs restarting once Postgres is back. If connections are exhausted, confirm `DATABASE_URL` uses the pooler (port 6543).

**Readiness "degraded" (Redis).** The app keeps working on in-memory caches, but rate limits and allotment locks are then per instance. Check the Upstash database and `UPSTASH_REDIS_URL`.

**Gemini quota errors.** DRHP jobs back off and retry the next day; on-demand analyses show a quota message. Raise the quota or lower `DRHP_AUTO_DAILY_LIMIT`; `GEMINI_FALLBACK_MODELS` lists models tried first.

**Registrar format changed** (registrar health success rate drops, `PARSE_ERROR` codes). Users still get the deep link. Set `REGISTRAR_DIRECT_QUERY=false` until the adapter and `tests/fixtures/registrars.ts` are updated from a real response.

**Push alerts not arriving.** Check the `/api/user/notification-settings` `pushConfigured` flag and the VAPID keys. `notification_log` records each attempt with its status and error.

**A user lost their phone and recovery codes.** Confirm who they are first (a reply from the registered address is the minimum; an attacker will try exactly this). Then turn two-factor off for that account: `delete from user_two_factor where user_id = (select id from users where email = '<address>');`

**Leaked secret.** Rotate it at the provider, update the Render environment variables, redeploy. For `PAN_ENCRYPTION_KEY`, stored PANs must be re-encrypted with the new key before the old one is removed; do not rotate it without a migration plan. It also encrypts two-factor secrets: after a change those users can only get in with a recovery code.

## Database migrations

Migrations live in `drizzle/` and are applied with drizzle-kit so its journal (`drizzle.__drizzle_migrations`) stays in sync:

```powershell
npx drizzle-kit migrate
```

(`DATABASE_URL` from `.env.local`.) New tables must enable row-level security with no policies and revoke `anon`/`authenticated` access, as in `0003` and `0005`.

## Backups and restore

Supabase takes daily backups on paid plans only; point-in-time recovery is an add-on. **On the free plan there is no backup unless you make one**, so run this on a schedule from a machine you control, and before every migration:

```bash
DATABASE_URL='postgres://…pooler.supabase.com:5432/postgres' npm run db:backup   # writes backups/ipolens-<time>.dump
```

Use the session pooler (port 5432). The client tools (`pg_dump`) must be at least the server's major version; on Windows run it from Git Bash or WSL. The dump holds personal data (encrypted PANs, names, emails): store it encrypted, away from the database. This repository is public, so never commit one or upload it as a CI artifact. Keep `PAN_ENCRYPTION_KEY` in a separate safe place: without it the PANs in a backup cannot be read.

**On Windows**, one script does the backup, the migration and the daily schedule. It asks for the URL once, stores it encrypted for your Windows user, and keeps the last 30 backups in `%LOCALAPPDATA%\IPOLENS\backups`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup-production.ps1 -Migrate -Schedule
```

Results and failures are in `%LOCALAPPDATA%\IPOLENS\backup.log`; look at it once a week. The backups are on one PC only, so copy one to another encrypted place regularly. Changing the Supabase password means updating `DATABASE_URL` in Render and running the script once with `-NewUrl`.

Restore into a new, empty database (the script refuses any other) and read the counts it prints:

```bash
TARGET_DATABASE_URL='postgres://…' npm run db:restore -- backups/ipolens-<time>.dump
```

CI runs this backup and restore on every change.

For a live restore and database cutover without losing accepted writes, stop all writers before taking the final backup (put the app in maintenance / read-only mode and pause scheduled `/api/scraper/sync` and `/api/cron/*` jobs), keep writes stopped while restoring into a new project and verifying row counts for `ipos`, `users`, `ipo_applications` and `family_pans`, switch `DATABASE_URL` and redeploy, and only then re-enable writes and crons. (If writes stayed enabled during the backup window, replay or reconcile any writes recorded after the backup timestamp before resuming live traffic.) Practise a restore once per quarter.

## Tests

| Command | What it covers |
| :--- | :--- |
| `npm test` | Vitest unit, route and service tests (in-memory PGlite database; never touches Supabase) |
| `npm run test:e2e` | Playwright: signed-out pages, phone layout, WCAG A/AA checks in both colour modes (starts `next start` on 3200 after `npm run build`). With `E2E_WITH_DATABASE=1` also two-factor and undo; those create accounts, so never point them at production |
| `npm run check:links` | Broken internal links on a running server |

CI (`.github/workflows/ci.yml`) runs all of them, plus type check, build and `npm audit`, on every push to `main` and every pull request.
