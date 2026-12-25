# Production readiness review: 2026-12-25

Scope: the whole repository at `fd5b586`, checked against a list of performance, UI, security, reliability, testing and deployment requirements. It builds on `docs/security/AUDIT_2026-11-27.md` (32 findings, already addressed). Everything under "Result" was run in a development container against a local Postgres 16, **not** against the live site, its Supabase project or its Vercel settings.

## 1. What was already in place, and what was missing

| Requirement | Before | Now |
| :--- | :--- | :--- |
| CDN for static assets | Vercel CDN; `public/` files sent `max-age=0` | `public/` files cached for a day; IPO lists cached 15 s at the CDN |
| Database indexes | most tables | added for sessions, notifications, watchlist, exchange snapshots |
| Code splitting | dashboard tabs | also charts and dialogs |
| Connection pooling | yes (max 5, pooler-safe) | unchanged |
| Images, fonts | `next/image`, system fonts | unchanged |
| Dark and light mode, saved | yes, in a cookie | contrast corrected in both |
| Toasts | success, error, info | also warning, and action buttons |
| Form validation | yes | field labels and error announcements fixed on the PAN form |
| Undo | allotment notes only | PANs, applications, holdings, watchlist |
| Loading and empty states | partly; the IPO list said "No IPOs match" while loading | placeholders, separate empty and failed states |
| Responsive, accessible | overflow test on phones | also automated WCAG 2.1 A/AA checks |
| Two-factor sign-in | **missing** | optional, authenticator app |
| Row-level security | on every table | on every table, including the two new ones (29 of 29) |
| Webhook signatures | not applicable: the app receives no webhooks. Cron calls use a constant-time bearer check | unchanged |
| Dependency vulnerabilities | **2 high, 1 low** in production dependencies | 0 |
| Input validation, XSS, CSRF, SQL injection, SSRF | covered by the November audit | unchanged |
| Headers, CORS, rate limits | yes | `Vary: Origin` added |
| Session management | yes; tokens stored readable | tokens stored hashed |
| Error tracking | **missing** (logs only) | Sentry-compatible, server and browser |
| Feature flags | **missing** | `FEATURE_FLAGS` |
| Health and readiness | yes | unchanged |
| Structured logs | yes; 28 API routes bypassed them | all API routes |
| Staging | **missing**; previews used the production database and secrets | own Neon database and keys for Vercel previews |
| Backups | a manual command | scripts, tested by restoring; schedule is yours to set |
| Tests | 660 unit, 13 browser | more of both (section 5) |
| CI | yes | also migrations, signed-in browser tests, restore check, post-deployment check |
| Environment validation | **missing** | at start-up and `npm run env:check` |
| Rollback procedure | generic text, wrong health URLs | written for this deployment |

## 2. Problems found

| # | Severity | Problem | Status |
| :--- | :--- | :--- | :--- |
| 1 | High | **Erasing personal data could fail silently.** Database errors were swallowed and the user was told everything was purged. Allotment notes, follows, push subscriptions, the P&L journal, the notification log and the sign-up PAN were never erased. | Fixed: one transaction; failure is reported |
| 2 | High | **Removing an IPO application did nothing in the database.** The API answered "removed" and the record came back on reload. | Fixed |
| 3 | High | `papaparse` denial of service through a crafted CSV (reachable by signed-in users uploading a portfolio) and `es-toolkit` code injection (not reachable here). These also made the CI audit step fail. | Fixed by updates |
| 4 | Medium | New applications, status changes and watchlist changes were reported as saved when the database write failed. On read errors the watchlist showed two invented stocks. | Fixed |
| 5 | Medium | Session tokens were stored readable, so a leaked backup would have contained working sessions. | Fixed; existing sessions stay valid |
| 6 | Medium | No second factor on accounts that hold family PANs. | Fixed (optional) |
| 7 | Medium | Server errors were visible only to someone reading logs; browser errors to nobody. | Fixed once `SENTRY_DSN` is set |
| 8 | Low | Starring an IPO while signed out looked saved. | Fixed |
| 9 | Low | Text below WCAG AA contrast and unlabelled controls on all nine pages checked. | Fixed |
| 10 | Low | `DEPLOYMENT.md` named health endpoints that do not exist. | Fixed |

## 3. Order of work

Data integrity and security, then error tracking, performance, interface, then tests and deployment. Tests for problems 1, 2 and 4 were written first and failed on the old code.

## 4. Main files

- Two-factor: `src/services/twoFactorStore.ts`, `src/lib/security/{totp,twoFactorApi}.ts`, `src/app/api/{auth,user}/two-factor/`, `src/components/settings/TwoFactorSettings.tsx`
- Data fixes: `src/lib/services/db-repository.service.ts`
- Monitoring: `src/instrumentation.ts`, `src/lib/monitoring/`, `src/lib/env.ts`, `src/lib/featureFlags.ts`
- Undo: `src/lib/client/pendingDeletes.ts`. Lazy charts: `src/components/charts/lazyCharts.tsx`
- Migration: `drizzle/0012_two_factor_session_indexes.sql` (only adds tables and indexes)
- Operations: `scripts/{check-env.mjs,db-backup.sh,db-restore.sh}`, `.github/workflows/`

New dependencies: `uqr` (QR code, server only, no dependencies of its own) and, for tests, `@axe-core/playwright`.

## 5. Result

| Check | Result |
| :--- | :--- |
| Unit, route and service tests | 700 of 700 passed (660 before) |
| Browser tests with a database | 35 of 35 passed |
| Browser tests without a database | 31 passed, 4 skipped (they need one) |
| Types, lint, production build, links | clean; lint has no errors, about 100 unused-variable warnings remain |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Backup, restore, row counts, indexes, row-level security | match |

Page weight and speed, 4x slower CPU and 1.6 Mbit/s, empty IPO database, single runs:

| Page | JavaScript | Load event | Layout shift (good: under 0.1) |
| :--- | :--- | :--- | :--- |
| `/` | 415 → 228 KB | 3.0 → 1.8 s | 0.18 → 0.05 |
| `/live-market` | 411 → 227 KB | 2.9 → 1.8 s | 0.20 → 0.05 |
| `/?tab=analyst` | 431 → 244 KB | 3.0 → 1.9 s | 0.07 → 0 |
| `/settings` | 170 → 172 KB | 1.5 → 1.5 s | 0.16 → 0.01 |

The main heading appears after about 1.1 s, as before: this work made pages lighter and steadier, not faster to first content.

Queries with 200,000 to 300,000 rows, without → with the new indexes: notifications 15.2 → 0.3 ms, watchlist 10.8 → 0.1 ms, sign out everywhere 10.9 → 0.1 ms, latest exchange snapshot 10.1 → 0.03 ms.

Load, 20 concurrent clients on 4 shared cores: `/` 208 requests/s (p95 100 ms), `/api/readyz` 566/s (p95 56 ms), `/api/ipos/open` 56/s (p95 376 ms). The last one is why the IPO lists are now cached at the CDN; that effect can only be measured on Vercel.

## 6. Before going live

- [ ] `npm run db:backup`, then `npm run db:migrate` on production, before the code
- [ ] `npm run env:check` with the production variables
- [ ] `SENTRY_DSN` set and one test error seen in the tracker
- [x] New preview deployments use staging's own database and keys
- [ ] Previews from before 2026-12-25 are deleted (they keep production values)
- [ ] The CI check `verify` is required, in GitHub and in Vercel Deployment Checks
- [ ] A scheduled backup, stored encrypted outside this repository
- [ ] An uptime monitor on `/api/readyz`
- [ ] Two-factor turned on for every admin account
- [ ] A rollback tried once on purpose

## 7. Limits and recommendations

- **Not verified:** the live site's settings, the new CI steps on GitHub, `verify-deployment.yml`, Google sign-in with two-factor against real Google, delivery to a real Sentry project, behaviour with production data volumes. No outside penetration test was done; nothing here shows the application is "completely secure".
- **There is no password reset.** Accounts without Google need manual help. It needs an email provider, which is your decision.
- Rate limits, including those on two-factor codes, are per instance until Redis is configured.
- `workers/` (optional Angel One feed, installed separately) still has known vulnerabilities in `smartapi-javascript`, some without a fix. Do not deploy it next to user data.
- `drizzle-kit` brings a moderate `esbuild` advisory that affects development only.
- Automated checks find only part of all accessibility problems; signed-in pages and dialogs were not all covered.
- The IPO tables in `IpoCategoriesTabs.tsx`, `IpoDetailModal.tsx` and `AiResearchView.tsx` are over 1,200 lines each and would be easier to change if split.
