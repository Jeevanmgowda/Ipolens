# IPOLENS

Follow an Indian IPO from the first subscription figures through allotment and listing. Compare demand across investor categories, track bids for family members and review holdings in one place.

[Open IPOLENS · sign-in required](https://ipolens.onrender.com/) · [Market architecture](#1-architecture) · [Configuration](#3-environment-variables) · [Send feedback](https://github.com/Jeevanmgowda/Ipolens/issues)

## Run the market dashboard locally

From the project root, use Node.js 22 and npm. Set `USE_MOCK_MARKET_DATA=true` in `.env.local` to explore simulated quotes without a broker account.

```sh
npm ci
npm run dev
```

Open [Live Market](http://localhost:3000/live-market) and check the **DEMO DATA** indicator. Simulated quotes are examples. Account and database features need a configured PostgreSQL database. See the [deployment notes](DEPLOYMENT.md) for setup.

**Data flow.** The Next.js server reads quotes from a market provider, caches updates and sends them to the dashboard. Live Upstox quotes require a server-side analytics or OAuth token. Keep tokens out of the browser and use synthetic examples when reporting issues.

## Live Market Feature

The **Live Market** engine provides live Indian IPO market subscription feeds, real-time Grey Market Premium (GMP) trend curves, and live listed-market candlestick charts.

### 1. Architecture

```text
External Market API (Upstox Market Data Feed V3 / NSE Scraper)
                             │
                             ▼
              Next.js 16 / Node.js Backend
                             │
    ┌────────────────────────┴────────────────────────┐
    ▼                                                 ▼
Provider Layer (UpstoxProvider / MockProvider)    In-Memory / Redis Cache
    │                                                 │
    └────────────────────────┬────────────────────────┘
                             │
            Server-Sent Events (SSE) / WebSocket
                             │
                             ▼
            React Real-Time Live Charts & Telemetry
```

- **Clean Provider Abstraction**:
  - `MarketDataProvider` interface implemented by `UpstoxProvider` and `MockMarketProvider`.
  - `IPODataProvider` interface implemented by `NSEIPOProvider` and `MockIPOProvider`.
- **Zero Secrets on Client**: All API keys, secrets, and bearer tokens reside exclusively on the server in environment variables.
- **Resilient Fallback**: If Upstox or external APIs disconnect or encounter rate-limits, the engine falls back gracefully without crashing.

---

### 2. API Providers

- **Upstox API (Market Data Feed V3)**: Preferred real-time market data provider for LTP, OHLC candles, and market depth.
- **National Stock Exchange (NSE India)**: Official primary market order book, category subscriptions, and bidding distribution curves.
- **Mock Provider (Free Development)**: Built-in deterministic simulated market generator conforming to Indian equity market microstructures.

---

### 3. Environment Variables

Create a `.env.local` file by copying `.env.example`:

```bash
cp .env.example .env.local
```

Only the **Required** rows are needed to run the app; everything else turns a feature on. Values marked *secret* must never be committed or exposed to the browser (only `NEXT_PUBLIC_*` variables reach the client).

**Core**

| Variable | Needed for | Default |
| :--- | :--- | :--- |
| `DATABASE_URL` (or `POSTGRES_URL`) | **Required.** Supabase Postgres connection string (*secret*). IPO data, accounts, allotment, DRHP. | none: database features report "unavailable" |
| `PAN_ENCRYPTION_KEY` | **Required in production.** AES-GCM key for PANs and HMAC key for PAN hashes (*secret*). Falls back to `NEXTAUTH_SECRET`; with neither set, production refuses to encrypt and development uses a fixed dev-only key. | none |
| `CRON_SECRET` | **Required in production.** Bearer secret for `/api/cron/*`, `/api/scraper/sync` and admin health (*secret*). | none: cron routes refuse requests |
| `NEXT_PUBLIC_SITE_URL` | Canonical URL for metadata, sitemap and links. | `http://localhost:3000` |
| `UPSTASH_REDIS_URL` / `REDIS_URL` | Shared rate limits, caches and allotment locks across instances (*secret*). | in-memory fallback (single instance only) |
| `CORS_ALLOWED_ORIGINS` | Extra comma-separated origins allowed to call the API. | same origin and localhost |
| `CLIENT_URL` | One more allowed origin (legacy). | none |
| `TRUSTED_PROXY_HOPS` | Proxies in front of the app, used to read the client IP for rate limits. | `1`; not used on Render |
| `APP_ENV` | `staging` or `production`, when the host does not say (Vercel sets `VERCEL_ENV`). Staging and preview sites tell search engines to stay away. | from `VERCEL_ENV` / `NODE_ENV` |
| `SENTRY_DSN` | Sends server and browser errors to Sentry or a compatible self-hosted server such as GlitchTip. Redacted: no PANs, emails, tokens or user ids. | errors only in the logs |
| `FEATURE_FLAGS` | Comma-separated `name=on`, `off` or `25%`. Flags: `two_factor_setup`, `ai_analysis`. | everything on |
| `LOG_LEVEL` | `debug`, `info`, `warn` or `error`. | `info` in production, `debug` otherwise |
| `NODE_ENV` | Set by Next.js. | `development` |

**Sign-in**

| Variable | Needed for | Default |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | Google sign-in button. | Google sign-in hidden |
| `GOOGLE_CLIENT_ID` | Server-side Google token audience check (falls back to the public id). | public id |
| `GOOGLE_CLIENT_SECRET` | Google OAuth (*secret*). | none |
| `NEXTAUTH_SECRET` | Fallback key for PAN encryption when `PAN_ENCRYPTION_KEY` is unset (*secret*). Prefer a dedicated `PAN_ENCRYPTION_KEY`. | none |

**AI (DRHP analyst, AI analysis)**

| Variable | Needed for | Default |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | Gemini summaries, embeddings and Q&A (*secret*). | AI features off |
| `GEMINI_ANALYSIS_MODEL` / `GEMINI_FAST_MODEL` | Models for analysis and quick tasks. | `gemini-flash-latest` |
| `GEMINI_EMBED_MODEL` | Embedding model for DRHP search. | `gemini-embedding-001` |
| `GEMINI_FALLBACK_MODELS` | Comma-separated models tried on quota errors. | `gemini-3.5-flash,gemini-flash-lite-latest` |
| `GEMINI_TRADING_MODEL` | Model for the indicator review. | `gemini-flash-lite-latest` |
| `GEMINI_TIMEOUT_MS` | Per-call timeout. | `90000` |
| `DRHP_AUTO_DAILY_LIMIT` | Automatic DRHP analyses per IST day (max 200). | `5` |
| `DRHP_ONDEMAND_DAILY_LIMIT` | User-started DRHP analyses per IST day (max 500). | `35` |
| `DRHP_EMBED_PAUSE_MS` | Pause between embedding batches (quota politeness). | `4000` |

**Allotment and alerts**

| Variable | Needed for | Default |
| :--- | :--- | :--- |
| `REGISTRAR_LINK_WATCH` | Every 30 min on allotment day (from 10:00 IST), check the public company lists of MUFG Intime, KFintech, Maashitla and Skyline (issuer names only, no PAN) and alert followers when an IPO appears, meaning its allotment link is open. `false` sends only the 6 PM IST fallback alert. | `true` |
| `REGISTRAR_DIRECT_QUERY` | `true` lets IPOLENS fetch results from MUFG Intime (Link Intime), KFintech, Maashitla and Skyline: **Check all now** in My results looks up all of a user's saved PANs, and users who opt in get it done automatically once results are out. Other registrars, Bigshare and Purva included, stay on their link. Compare the first results with the registrar's site. | `false` (registrar deep links) |
| `ALLOTMENT_SCAN_BUDGET` | Saved-PAN registrar look-ups per allotment cycle (every 15 minutes, see `docs/operations.md`), across all users. `0` turns the saved-PAN scan off. | `200` |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Browser push alerts (private key is *secret*). Generate with `npx web-push generate-vapid-keys`. | push off |
| `VAPID_SUBJECT` | Contact for push services (`mailto:` or URL). | `mailto:alerts@ipolens.invalid` |

**Market data**

| Variable | Needed for | Default |
| :--- | :--- | :--- |
| `USE_MOCK_MARKET_DATA` | Free development without broker keys. | `true` |
| `UPSTOX_ANALYTICS_TOKEN` | 1-year read-only token for live quotes (recommended, *secret*). | none |
| `UPSTOX_CLIENT_ID` / `UPSTOX_CLIENT_SECRET` / `UPSTOX_REDIRECT_URI` | Upstox OAuth (secret is *secret*). | none |
| `UPSTOX_ACCESS_TOKEN` | Daily OAuth token (fallback; also stored after login, *secret*). | none |
| `UPSTOX_API_KEY` / `UPSTOX_API_SECRET` | Alternative names for the Upstox app credentials. | none |
| `UPSTOX_MOBILE`, `UPSTOX_PIN`, `UPSTOX_TOTP_KEY` / `UPSTOX_TOTP_SECRET` | Local-only automated Upstox login (*secret*; never set in production). | none |
| `UPSTOX_PUPPETEER_NO_SANDBOX` | `true` only in containers that need Chromium without a sandbox. | `false` |
| `ANGEL_ONE_API_KEY`, `ANGEL_ONE_CLIENT_CODE`, `ANGEL_ONE_JWT_TOKEN`, `ANGEL_ONE_REFRESH_TOKEN`, `ANGEL_ONE_FEED_TOKEN` | Angel One SmartAPI feed (tokens are *secret*). | none |
| `LOGO_DEV_TOKEN` | Company logos from logo.dev. | initials badge |

**Site and tooling**

| Variable | Needed for | Default |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_CONTACT_EMAIL` / `NEXT_PUBLIC_CONTACT_PHONE` | Contact details in the footer and on `/contact`. | hidden |
| `IPOLENS_URL`, `IPOLENS_WARMUP`, `PORT` | `scripts/ingest.mjs` target, warm-up toggle and port. | `http://localhost:3000`, on, `3000` |
| `LINK_CHECK_BASE_URL` | `npm run check:links` target. | `http://localhost:3000` |
| `E2E_BASE_URL`, `E2E_BROWSER_CHANNEL` | Run Playwright against a running server with an installed browser (e.g. `msedge`). | starts `next start` on 3200 |

Operations (health checks, logs, crons, incidents, backups): see [docs/operations.md](docs/operations.md).

---

### 4. How to Obtain API Credentials

#### Upstox Market Data Feed V3
1. Register or log in to the **[Upstox Developer Console](https://developer.upstox.com/)**.
2. Navigate to **Apps** and click **New App**.
3. Set your Redirect URI to `http://localhost:3000/api/auth/callback/upstox`.
4. Copy your **API Key** into `UPSTOX_CLIENT_ID` and **API Secret** into `UPSTOX_CLIENT_SECRET`.
5. **Recommended:** generate an **Analytics Token** for the app and set `UPSTOX_ANALYTICS_TOKEN`. It is read-only, valid for about a year, and covers quotes, historical candles and the V3 WebSocket feed, so live data never stops at the daily 3:30 AM IST expiry.
6. Optional: authenticate via OAuth2 at `/api/auth/upstox` to generate a daily `UPSTOX_ACCESS_TOKEN`. The callback stores it in Redis + Postgres (`provider_tokens`), so all instances (including Vercel) use it without a restart.

All Upstox calls go through `src/lib/upstox/client.ts` (`upstoxFetch`). It picks the Analytics Token first and then the daily token. It retries once with a newer token after a 401 and backs off on 429/5xx. When no token is available, services keep their NSE/Yahoo/mock fallbacks. `/api/auth/upstox/status` reports which token is active (`tokenKind`, `tokenSource`, `expiresAt`).

#### Gemini AI (DRHP Prospectus Analysis)
1. Visit **[Google AI Studio](https://aistudio.google.com/)**.
2. Create an API Key and place it in `GEMINI_API_KEY`.

---

### 5. How to Run in Mock Mode (Free Development)

No paid API keys or exchange logins are required to run and test the complete application.

1. Ensure `USE_MOCK_MARKET_DATA=true` is set in your `.env.local` (or leave it unset; it defaults to `true`).
2. Run the development server:
   ```bash
   npm run dev
   ```
3. Navigate to `http://localhost:3000/live-market`.
4. The dashboard will display the **🟡 DEMO DATA** status chip with realistic price action, tick feeds, subscription books, and GMP trends.

---

### 6. How to Enable Live Mode

To connect to live exchange feeds:

1. Add your valid credentials to `.env.local`:
   ```env
   USE_MOCK_MARKET_DATA=false
   UPSTOX_CLIENT_ID=your_client_id
   UPSTOX_CLIENT_SECRET=your_client_secret
   UPSTOX_ACCESS_TOKEN=your_live_token
   ```
2. Restart the development server.
3. The dashboard will display the **🟢 LIVE** status indicator.

---

### 7. Real-Time Streaming Architecture

- **SSE / WebSocket Endpoint**: `/api/market/stream?symbols=SWIGGY,TATATECH`
- Emits high-frequency JSON ticks containing:
  - `ltp`: Last Traded Price
  - `change`: Absolute price delta
  - `changePercent`: Percentage change
  - `volume`: Cumulative traded volume
  - `high`, `low`, `open`, `close`
- Frontend components auto-reconnect on network drops and gracefully handle offline states.

---

### 8. Database Schema Extensions

Drizzle ORM schema has been extended in `src/db/schema.ts` with:

- `iposTable`: Master table for IPO issues and company metadata.
- `ipoSubscriptionsTable`: Historical and live category-wise subscription multiples.
- `ipoGmpHistoryTable`: Timestamps, price deltas, and estimated listing gains.
- `marketQuotesTable`: Cached real-time market quotes (LTP, OHLC, volume).
- `marketOhlcTable`: Intraday and historical candlestick bars.
- `marketWatchlistTable`: User-curated watchlist with alerts and tracking.

---

### 9. API Endpoints

#### Live Market & Overview
- `GET /api/live-market` — Full market overview, top gainers, top subscribed, and active alerts.
- `GET /api/ipos/upcoming` — Forthcoming IPOs.
- `GET /api/ipos/open` — Currently active IPOs open for bidding.
- `GET /api/ipos/closed` — Issues that have concluded bidding.
- `GET /api/ipos/listed` — Newly and recently listed IPOs with day change %.

#### IPO Details & Analytics
- `GET /api/ipos/:symbol` — Deep-dive prospectus, timetable, and registrar details.
- `GET /api/ipos/:symbol/subscription` — Real-time subscription breakdown (Retail, NII, QIB, Employee, Total).
- `GET /api/ipos/:symbol/gmp` — Current Grey Market Premium and percentage estimate.
- `GET /api/ipos/:symbol/gmp/history?timeframe=7D` — Historical GMP trend curve (`1D`, `7D`, `1M`, `All`).

#### Market Quotes & Charts
- `GET /api/market/:symbol/quote` — Live ticker quote (LTP, OHLC, day change, volume).
- `GET /api/market/:symbol/ohlc?timeframe=1D` — Multi-timeframe OHLC candlestick bars (`1m` to `1M`).
- `GET /api/market/stream?symbols=...` — Real-time Server-Sent Events tick stream.
- `GET /api/market/watchlist` — Retrieve saved symbols.
- `POST /api/market/watchlist` — Add or remove symbols from watchlist.

---

### 10. Regulatory Disclaimer

> **Grey Market Premium (GMP) Disclaimer:**
> Grey Market Premium is an unofficial, unregulated indicator traded over-the-counter and is not endorsed by SEBI, NSE, or BSE. GMP does not guarantee actual listing gains or exchange opening prices.

---

### 11. IPO Data in Supabase (single store)

Every IPO the app shows is read from Supabase. Nothing is read from `data/ipos.json` or the
hardcoded registries at runtime. The sync (`src/lib/ingestion/`) writes:

| Table | What | Source |
| --- | --- | --- |
| `ipos` | issue calendar, price band, lot, issue size, fresh/OFS, registrar, RHP/DRHP links | InvestorGain detail pages, BSE public issues |
| `ipo_subscription` | category-wise subscription snapshots | InvestorGain |
| `ipo_gmp_history` | daily grey-market premium, with source and time | InvestorGain |
| `market_quotes` | delayed price for IPOs listed in the last 12 months | Yahoo Finance |

Unknown values stay empty and the UI shows "—". The AI GMP estimate is used only where there is
no market GMP, and is always labelled "AI Predicted".

#### Running the sync (needs `DATABASE_URL` and `CRON_SECRET` in `.env.local`, dev server running)

```bash
npm run ingest          # one live sync (open/upcoming/recent IPOs, GMP, subscription, quotes)
npm run ingest:all      # first load: live sync, 12-month backfill, then data/ipos.json import
npm run ingest:watch    # keep syncing: every 15 min in market hours (IST), hourly otherwise
node scripts/ingest.mjs backfill [startId]   # resume or restart the 12-month backfill
```

Set `IPOLENS_URL` if the dev server is not on `http://localhost:3000`.

#### Endpoints
- `GET /api/scraper/sync` — counts per lifecycle stage from Supabase and the last sync run.
  With `Authorization: Bearer $CRON_SECRET` (the GitHub Actions schedule, see docs/operations.md) it runs a live sync.
- `POST /api/scraper/sync` `{ "mode": "live" | "backfill" | "import-json" }` — CRON_SECRET bearer or an admin session.

> Do not run `npm run db:push`: the schema is managed by the migrations in `drizzle/`.

The Python scripts in `scripts/scraper/` are kept for reference only; the app no longer runs them.

---

### 11b. DRHP Analyst (every IPO)

Each IPO's real offer document (the RHP when filed, else the DRHP, from the links stored in
`ipos.raw`) is downloaded from SEBI/BSE/NSE, split into page-numbered, section-aware chunks and
stored in Supabase (`drhp_documents`, `drhp_pages`, `drhp_chunks`). An LLM (Groq's GPT-OSS when
`GROQ_API_KEY` is set, otherwise Gemini; Gemini is always the fallback) extracts the facts for
the 4-factor checklist from retrieved excerpts with page citations; the rating out of 10 is
computed by fixed rules (`src/lib/services/drhp/scoring.ts`):

1. OFS vs fresh issue · 2. 3-year cash flow and P&L · 3. valuation vs listed peers · 4. risks and growth

- Runs automatically: `node scripts/ingest.mjs drhp` (one analysis), `npm run ingest:watch`
  (one per cycle), and the scheduled call to `/api/scraper/sync?mode=drhp` (GitHub Actions, see docs/operations.md). Open IPOs go first.
- `GET /api/ipos/[symbol]/drhp` returns the status and analysis; signed-in users can start one
  (`POST`) and ask questions answered only from the document (`POST /api/ipos/[symbol]/drhp/ask`).
- Free-tier friendly: chunks are searchable by full text immediately; embeddings are added a few
  at a time and topped up on later runs.

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | — | required |
| `GEMINI_ANALYSIS_MODEL` / `GEMINI_FAST_MODEL` | `gemini-flash-latest` | generation models |
| `GEMINI_FALLBACK_MODELS` | `gemini-3.5-flash,gemini-flash-lite-latest` | tried when a model is overloaded or out of quota |
| `GEMINI_EMBED_MODEL` | `gemini-embedding-001` | 768-dim embeddings |
| `DRHP_AUTO_DAILY_LIMIT` | `5` | new analyses per IST day |
| `GROQ_API_KEY` | — | optional, free at console.groq.com; enables Groq as the primary model |
| `DRHP_LLM_PROVIDER` | `auto` | `auto` (Groq if keyed, then Gemini), `groq` or `gemini` |
| `GROQ_ANALYSIS_MODEL` / `GROQ_FAST_MODEL` | `openai/gpt-oss-120b` / `openai/gpt-oss-20b` | checklist extraction / summary, Q&A, trading review |
| `GROQ_REASONING_EFFORT` | `medium` | reasoning depth for the analysis model |
| `GROQ_MAX_INPUT_TOKENS` | `5000` | per-request input budget (free tier ≈ 8K tokens/min, so calls are paced) |

Re-run existing analyses with the new model: `node scripts/ingest.mjs drhp-reanalyse AJPACK,AIRPRO`
(counts toward `DRHP_ONDEMAND_DAILY_LIMIT`).

### 12. Troubleshooting

- **Server-Sent Events / WebSocket connection dropped:**
  The frontend chart displays `🔴 DISCONNECTED` and triggers exponential backoff reconnection. Check your network or refresh with the Sync button.
- **Unlisted IPO chart showing benchmark:**
  Primary issues that have not listed on the exchange do not have secondary market ticker symbols; IPOLENS automatically displays the primary issue order book and NIFTY 50 reference feed.
- **Stale Cache:**
  Click the "Sync NSE" or "Refresh" button in the header to purge in-memory cache and fetch fresh exchange telemetry.
