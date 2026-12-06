import { test, expect } from '@playwright/test';

// These cover a returning visitor; a brand-new visitor is sent to sign in first (first-visit.spec.ts).
test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([{ name: 'ipolens_visited', value: '1', url: baseURL! }]);
});

/** Mobile layout: navigation moves into the menu and the page never scrolls sideways. */

test('mobile menu opens the section links', async ({ page }) => {
  await page.goto('/');
  const menu = page.getByRole('button', { name: 'Open menu' });
  await expect(menu).toBeVisible();
  await menu.click();
  await expect(page.getByRole('link', { name: /Allotment Check/ }).or(page.getByRole('button', { name: /Allotment Check/ })).first()).toBeVisible();
});

test('pages do not overflow horizontally on a phone', async ({ page }) => {
  for (const path of ['/', '/?tab=allotment', '/signin', '/terms']) {
    await page.goto(path);
    // The live market stream keeps the network busy, so wait for the page itself, not network idle.
    await page.waitForLoadState('load');
    await page.locator('footer').waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(1);
  }
});
