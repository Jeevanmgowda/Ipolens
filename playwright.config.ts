import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end smoke tests (e2e/*.spec.ts). They need no database or API keys: every page must
 * render and degrade gracefully without them, which is also how CI runs them.
 *
 *  - CI: builds once, then Playwright starts `next start` on port 3200 with its own Chromium.
 *  - Locally: point at a running server instead of starting one, using an installed browser:
 *      $env:E2E_BASE_URL='http://localhost:3000'; $env:E2E_BROWSER_CHANNEL='msedge'; npm run test:e2e
 */

const baseURL = process.env.E2E_BASE_URL || 'http://localhost:3200';
const channel = process.env.E2E_BROWSER_CHANNEL || undefined;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], channel }, testIgnore: /mobile\.spec\.ts/ },
    { name: 'mobile', use: { ...devices['Pixel 7'], channel }, testMatch: /mobile\.spec\.ts/ },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: 'npx next start -p 3200',
        url: 'http://localhost:3200/api/healthz',
        timeout: 120_000,
        reuseExistingServer: !process.env.CI,
      },
});
