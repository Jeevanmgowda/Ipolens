# IPOLENS — Product Requirements & Task List (PRD)

## Context
- **Repository:** `IPOLENS` (`main` branch, Next.js 16 + TypeScript + Drizzle ORM + Supabase Postgres)
- **Completed:** Phase 0 (schema alignment), Phase 1 & 4 (security remediation + CI guardrails), Phase 2 (security audit), Phase 3 (Supabase live IPO ingestion, backfill, real quotes, and real charts).
- **Verification rule:** After any task, run `npx tsc --noEmit` and `npm test`.

## Tasks

### Phase 5 — DRHP Analyst for Every IPO
- [ ] Wire real `unpdf` + pgvector RAG pipeline to Upcoming, Open, and recent (30-day) Closed/Listed IPOs with RHP/DRHP links (respecting `DRHP_AUTO_DAILY_LIMIT=5`).
- [ ] Add DRHP rating badge and verdict to IPO cards, plus a DRHP Analysis tab in the IPO detail modal and a comparison table.

### Phase 6 — Allotment Checker for Every IPO
- [ ] Pre-resolve registrar company IDs daily and wire `/allotment/[symbol]` linked from IPO cards in their allotment window.
- [ ] Add listing-day P&L refresh and registrar health metrics.

### Phase 7 — Site Polish & Mobile
- [ ] Add responsive hamburger menu and verify zero horizontal overflow at 360px, 390px, 768px, and 1280px.
- [ ] Add shared footer with working legal/contact links, `not-found.tsx`, `error.tsx`, `global-error.tsx`, `loading.tsx`, and built-in toast feedback.

### Phase 8 — Production Readiness
- [ ] Add `/api/healthz` and `/api/readyz` endpoints, Playwright E2E smoke tests, and verify DB indexes & cache headers.
