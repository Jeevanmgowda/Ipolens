import { test, expect, type Page } from '@playwright/test';

/**
 * Smoke tests for the public, signed-out experience. They hold with or without a database.
 * Signed-in flows (family check, noted results, DRHP on a real IPO) need a seeded database and are
 * covered by the Vitest route/service tests.
 */

/** Fails the test on uncaught page errors; expected signed-out 401s are not page errors. */
function watchPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
}

test('home loads the IPO radar with navigation and footer', async ({ page }) => {
  const errors = watchPageErrors(page);
  const res = await page.goto('/');
  expect(res?.status()).toBe(200);
  await expect(page).toHaveTitle(/IPOLENS/);
  await expect(page.getByRole('banner').getByRole('link', { name: 'IPOLENS home' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  const footer = page.locator('footer');
  for (const name of ['Terms', 'Privacy']) await expect(footer.getByRole('link', { name })).toBeVisible();
  expect(errors).toEqual([]);
});

test('pages carry a nonce CSP and a request id', async ({ page }) => {
  const res = await page.goto('/');
  const headers = res!.headers();
  expect(headers['content-security-policy']).toMatch(/script-src[^;]*'nonce-[A-Za-z0-9+/=_-]+'/);
  expect(headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
});

test('allotment checker shows its tools and registrar links when signed out', async ({ page }) => {
  const errors = watchPageErrors(page);
  await page.goto('/?tab=allotment');
  await expect(page.getByRole('heading', { name: 'Allotment check' })).toBeVisible();
  const tabs = page.getByRole('tablist', { name: 'Allotment tools' });
  for (const name of ['Check a PAN', 'Family check', 'My results', 'Alerts', 'Registrar links', 'Paste result']) {
    await expect(tabs.getByRole('tab', { name })).toBeVisible();
  }

  await tabs.getByRole('tab', { name: 'Family check' }).click();
  await expect(page.getByRole('link', { name: 'Sign in' }).first()).toBeVisible();

  await tabs.getByRole('tab', { name: 'Registrar links' }).click();
  await expect(page.getByText('MUFG Intime India (formerly Link Intime)')).toBeVisible();
  await expect(page.getByText('BSE allotment status')).toBeVisible();
  const open = page.getByRole('link', { name: 'Open' }).first();
  await expect(open).toHaveAttribute('target', '_blank');
  await expect(open).toHaveAttribute('rel', /noopener/);

  await tabs.getByRole('tab', { name: 'Paste result' }).click();
  await page.getByPlaceholder("Paste the registrar's result here").fill('Applicant ABCDE1234F  Shares Applied 150  Shares Allotted 150');
  await page.getByRole('button', { name: 'Read result' }).click();
  await expect(page.getByText(/Status:/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('sign-in page renders the form without submitting anything', async ({ page }) => {
  await page.goto('/signin');
  await expect(page.getByRole('heading', { name: /Sign In to IPOLENS/i })).toBeVisible();
  // Labels are not yet associated with their inputs (accessibility follow-up), so match by type.
  await expect(page.locator('main input[type="email"]').first()).toBeVisible();
  await expect(page.locator('main input[type="password"]').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Sign In to Terminal/i })).toBeVisible();
  await expect(page.getByRole('link', { name: /sign up|create/i }).first()).toHaveAttribute('href', '/signup');
});

test('unknown pages return the 404 page', async ({ page }) => {
  const res = await page.goto('/definitely-not-a-page');
  expect(res?.status()).toBe(404);
  await expect(page.getByText('This page doesn’t exist')).toBeVisible();
});

test('legal pages render', async ({ page }) => {
  for (const path of ['/terms', '/privacy', '/disclaimer']) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    await expect(page.locator('main h1').first()).toBeVisible();
  }
});

test('probes and auth-gated APIs answer correctly', async ({ request }) => {
  const live = await request.get('/api/healthz');
  expect(live.status()).toBe(200);
  expect(live.headers()['x-request-id']).toBeTruthy();

  const ready = await request.get('/api/readyz');
  expect([200, 503]).toContain(ready.status());
  expect(Object.keys((await ready.json()).checks)).toEqual(['database', 'redis']);

  for (const path of ['/api/allotment/notes?symbol=TESTIPO', '/api/allotment/follow?symbol=TESTIPO', '/api/notifications']) {
    expect((await request.get(path)).status(), path).toBe(401);
  }
  const cron = await request.get('/api/cron/allotment');
  expect([401, 403]).toContain(cron.status());
});
