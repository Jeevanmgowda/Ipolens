#!/usr/bin/env node

/**
 * IPOLENS — Development Server with Upstox Token Lifecycle Management
 * 
 * Automatically manages Upstox market data access tokens when running `npm run dev`:
 * 1. Checks if USE_MOCK_MARKET_DATA is enabled or Upstox credentials are configured.
 * 1b. If UPSTOX_ANALYTICS_TOKEN is set and valid: starts immediately (no daily refresh needed).
 * 2. Inspects existing UPSTOX_ACCESS_TOKEN for validity (JWT expiration in <1ms).
 * 3. If token is valid: starts Next.js dev server immediately (<50ms).
 * 4. If token is expired or missing:
 *    - In headless mode (mobile, PIN, TOTP): refreshes token in background (~3s) and writes to .env.local.
 *    - In fallback mode: starts dev server and prints the 1-click browser auth link.
 * 5. Passes all CLI flags (e.g., -p 3001, --turbopack) directly to Next.js.
 * 
 * Usage:
 *   npm run dev
 *   npm run dev -- --refresh        (force refresh token)
 *   npm run dev -- --skip-token     (skip token check and start Next.js directly)
 *   npm run dev -- -p 3001          (custom port forwarded to Next.js)
 */

import fs from 'fs';
import path from 'path';
import net from 'net';
import { spawn } from 'child_process';
import { readEnvConfig, checkTokenValidity, refreshUpstoxToken, verifyTokenWithUpstox } from './getUpstoxToken.mjs';

async function main() {
  const rawArgs = process.argv.slice(2);
  const forceRefresh = rawArgs.includes('--force-refresh') || rawArgs.includes('-r') || rawArgs.includes('--refresh');
  const skipToken = rawArgs.includes('--skip-token') || rawArgs.includes('--no-token');
  const nextArgs = rawArgs.filter(arg => !['--force-refresh', '-r', '--refresh', '--skip-token', '--no-token'].includes(arg));

  const config = readEnvConfig();

  console.log('\n\x1b[38;2;14;165;233m┌────────────────────────────────────────────────────────┐\x1b[0m');
  console.log('\x1b[38;2;14;165;233m│\x1b[0m       \x1b[1m\x1b[37mIPOLENS — Development Server with Upstox\x1b[0m        \x1b[38;2;14;165;233m│\x1b[0m');
  console.log('\x1b[38;2;14;165;233m└────────────────────────────────────────────────────────┘\x1b[0m\n');

  // Check scraper feed status (scripts/scraper/ -> data/ipos.json)
  const dataPath = path.resolve(process.cwd(), 'data', 'ipos.json');
  if (fs.existsSync(dataPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(dataPath, 'utf-8'));
      const count = Array.isArray(data.ipos) ? data.ipos.length : 0;
      console.log(`\x1b[32m[IPOLENS] ✓ IPO Scraper cache active (${count} records in data/ipos.json)\x1b[0m`);
    } catch {
      // Ignore JSON parse error
    }
  } else {
    console.log('\x1b[90m[IPOLENS] ℹ️  data/ipos.json not found. Run "npm run scrape" to scrape NSE, BSE & GMP data.\x1b[0m');
  }

  await checkDatabaseReachable(config.envPath);

  if (skipToken) {
    console.log('\x1b[33m[IPOLENS]\x1b[0m ⏭️  Skipping Upstox token check (--skip-token).\n');
    return startNextDev(nextArgs);
  }

  if (config.useMock) {
    console.log('\x1b[33m[IPOLENS]\x1b[0m ℹ️  USE_MOCK_MARKET_DATA=true. Running dev server with simulated market data.\n');
    return startNextDev(nextArgs);
  }

  // Preferred path: the 1-year read-only Analytics Token covers all live market data,
  // so no daily login (and no headless browser) is needed. Skipped by --refresh.
  const analytics = (config.analyticsToken || '').trim();
  if (!forceRefresh && analytics.length >= 20 && !analytics.startsWith('your_')) {
    const check = await verifyTokenWithUpstox(analytics);
    if (check === null) {
      console.log('\x1b[33m[IPOLENS] ⚠️  Could not reach Upstox to verify UPSTOX_ANALYTICS_TOKEN (offline?). Using it anyway.\x1b[0m\n');
      return startNextDev(nextArgs);
    }
    if (check.valid) {
      console.log('\x1b[32m[IPOLENS] ✓ Upstox Analytics Token active: live market data needs no daily refresh.\x1b[0m\n');
      return startNextDev(nextArgs);
    }
    console.log(`\x1b[33m[IPOLENS] ⚠️  UPSTOX_ANALYTICS_TOKEN rejected by Upstox (HTTP ${check.status ?? '?'}). Regenerate it in the developer portal. Falling back to the daily token.\x1b[0m`);
  }

  if (!config.clientId || !config.clientSecret) {
    console.log('\x1b[33m[IPOLENS]\x1b[0m ℹ️  Upstox credentials not configured in .env.local. Starting Next.js in demo mode.\n');
    return startNextDev(nextArgs);
  }

  // Check token status
  if (!forceRefresh) {
    const validity = checkTokenValidity(config);
    if (validity.valid) {
      console.log(`\x1b[32m[IPOLENS] ✓ Upstox session active for account ${validity.account} (~${validity.hoursLeft}h remaining).\x1b[0m\n`);
      return startNextDev(nextArgs);
    } else {
      console.log(`\x1b[33m[IPOLENS] ⚠️  Upstox access token needs refresh: ${validity.reason}\x1b[0m`);
    }
  } else {
    console.log('\x1b[36m[IPOLENS] 🔄 Force refresh requested (--refresh).\x1b[0m');
  }

  // Token needs refresh
  if (config.userMobile && config.userPin && config.totpKey) {
    console.log('\x1b[36m[IPOLENS] ⚡ Refreshing token automatically via headless worker (Zero interaction)...\x1b[0m');
    try {
      const res = await refreshUpstoxToken({ config, headlessOnly: true });
      if (res && res.success) {
        console.log(`\x1b[32m[IPOLENS] 🎉 Upstox token successfully updated in .env.local!\x1b[0m\n`);
      } else {
        console.warn(`\x1b[33m[IPOLENS] ⚠️  Headless refresh could not complete. Continuing to launch dev server...\x1b[0m`);
        console.log(`\x1b[90m[IPOLENS] (Tip: Run "npm run upstox:token" in another terminal or visit /api/auth/upstox to re-authenticate)\x1b[0m\n`);
      }
    } catch (err) {
      console.warn(`\x1b[33m[IPOLENS] ⚠️  Token refresh encountered an issue: ${err.message}\x1b[0m`);
      console.log(`\x1b[90m[IPOLENS] Continuing with dev server launch...\x1b[0m\n`);
    }
  } else {
    console.log('\x1b[33m[IPOLENS] ℹ️  Headless credentials not set. Launching Next.js on port 3000.\x1b[0m');
    console.log(`\x1b[36m[IPOLENS] 👉 Connect Upstox via browser: http://localhost:3000/api/auth/upstox\x1b[0m\n`);
  }

  return startNextDev(nextArgs);
}

/** Reads DATABASE_URL / POSTGRES_URL from the environment or .env.local. */
function readDatabaseUrl(envPath) {
  let url = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
  if (!url && envPath && fs.existsSync(envPath)) {
    const m = fs.readFileSync(envPath, 'utf8').match(/^\s*(?:DATABASE_URL|POSTGRES_URL)\s*=\s*(.+)$/m);
    if (m) url = m[1].trim().replace(/^["']|["']$/g, '');
  }
  return url;
}

/** Same rule as src/db/connectionHint.ts (kept in sync; this script cannot import TypeScript). */
function databaseConnectionHint(host) {
  if (/^db\.[a-z0-9]+\.supabase\.co$/i.test(host)) {
    return 'Supabase direct host (db.<project>.supabase.co) is IPv6-only. Use the "Session pooler" string from Supabase -> Connect (…pooler.supabase.com:5432) as DATABASE_URL. Also check the project is not paused.';
  }
  if (/\.pooler\.supabase\.com$/i.test(host)) {
    return 'Check the Supabase project is not paused and DATABASE_URL credentials are current.';
  }
  return 'Check DATABASE_URL and that the database accepts connections from this machine.';
}

/**
 * Quick TCP check (≤4s) so a broken DATABASE_URL is reported at startup, not as page errors.
 * The app still starts: IPO pages fall back to live NSE data while the database is unreachable.
 */
async function checkDatabaseReachable(envPath) {
  const raw = readDatabaseUrl(envPath);
  if (!raw || !raw.startsWith('postgres')) return;
  let host = '';
  let port = 5432;
  try {
    // Password may contain '@'; host is after the last one.
    const afterAt = raw.slice(raw.lastIndexOf('@') + 1);
    const hp = afterAt.split(/[/?#]/)[0];
    const idx = hp.lastIndexOf(':');
    host = idx > -1 ? hp.slice(0, idx) : hp;
    port = idx > -1 ? parseInt(hp.slice(idx + 1), 10) || 5432 : 5432;
  } catch {
    return;
  }
  if (!host) return;

  const result = await new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (r) => { socket.destroy(); resolve(r); };
    socket.setTimeout(4000, () => done('TIMEOUT'));
    socket.once('connect', () => done('OK'));
    socket.once('error', (e) => done(e.code || 'ERROR'));
  });

  if (result === 'OK') {
    console.log(`\x1b[32m[IPOLENS] ✓ Database reachable (${host}:${port})\x1b[0m`);
    return;
  }
  console.log(`\x1b[33m[IPOLENS] ⚠️  Database NOT reachable (${host}:${port} → ${result}). IPO pages will show live NSE data until this is fixed.\x1b[0m`);
  console.log(`\x1b[33m[IPOLENS]    Fix: ${databaseConnectionHint(host)}\x1b[0m`);
}

/**
 * Spawns the Next.js development server and forwards CLI args and signals
 */
function startNextDev(nextArgs = []) {
  const nextCli = path.resolve(process.cwd(), 'node_modules', 'next', 'dist', 'bin', 'next');
  
  if (!fs.existsSync(nextCli)) {
    console.error('❌ Could not locate Next.js binary in node_modules.');
    process.exit(1);
  }

  console.log(`\x1b[36m[IPOLENS]\x1b[0m 🚀 Launching Next.js development server...\n`);

  const child = spawn(process.execPath, [nextCli, 'dev', ...nextArgs], {
    stdio: 'inherit',
    env: { ...process.env },
  });

  const forward = (sig) => {
    try {
      if (child && !child.killed) child.kill(sig);
    } catch {}
  };

  process.on('SIGINT', () => forward('SIGINT'));
  process.on('SIGTERM', () => forward('SIGTERM'));

  child.on('exit', (code, signal) => {
    process.exit(code ?? (signal ? 1 : 0));
  });

  if (process.env.IPOLENS_WARMUP !== 'false') {
    warmUp(resolvePort(nextArgs)).catch(() => {});
  }
}

function resolvePort(args) {
  const i = args.findIndex((a) => a === '-p' || a === '--port');
  return Number(i >= 0 ? args[i + 1] : process.env.PORT) || 3000;
}

/**
 * Turbopack compiles each route on its first request. Requesting the pages and IPO routes once
 * after start-up means the first click on a card (Details, GMP, Chart) does not wait for a compile.
 */
async function warmUp(port) {
  const base = `http://localhost:${port}`;
  const get = (path) => fetch(base + path, { signal: AbortSignal.timeout(120_000) }).catch(() => null);
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const res = await get('/api/health');
    if (res && res.status < 500) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  const started = Date.now();
  await Promise.all(['/', '/live-market'].map(get));
  const lists = await Promise.all(['/api/live-market', '/api/ipos/open', '/api/ipos/upcoming', '/api/ipos/closed', '/api/ipos/listed'].map(get));
  let open = null;
  let listed = null;
  try { open = (await lists[1]?.json())?.data?.[0]?.symbol ?? null; } catch {}
  try { listed = (await lists[4]?.json())?.data?.[0]?.symbol ?? null; } catch {}
  const sym = encodeURIComponent(open || listed || 'NIFTY');
  const lsym = encodeURIComponent(listed || open || 'NIFTY');
  const today = new Date().toISOString().slice(0, 10);
  await Promise.all(
    [
      `/api/ipos/${sym}`,
      `/api/ipos/${sym}/subscription`,
      `/api/ipos/${sym}/gmp/history?timeframe=7D`,
      `/api/ipos/live-updates?symbols=${sym}`,
      `/api/ipos/quotes?symbols=${lsym}`,
      `/api/ipos/chart?symbol=${lsym}&range=1mo`,
      `/api/ipos/charts?instrumentKey=${lsym}&interval=day&from=${today}&to=${today}`,
      `/api/market/${lsym}/quote`,
      `/api/market/${lsym}/ohlc?timeframe=1D`,
      '/api/ipo-logo?symbol=NIFTY&name=NIFTY',
    ].map(get)
  );
  console.log(`[36m[IPOLENS][0m ✓ Routes pre-compiled in ${Math.round((Date.now() - started) / 1000)}s (first clicks will be fast).`);
}

main();

