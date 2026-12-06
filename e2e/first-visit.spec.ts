import { test, expect } from '@playwright/test';

/** A brand-new visitor starts on the sign-in page (with Create account), but only once. */

test('first visit goes to sign in, then the app is reachable', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByRole('heading', { name: /Sign in to your account/i })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Create Account', exact: true })).toHaveAttribute('href', '/signup');

  // Second visit: no redirect.
  const res = await page.goto('/');
  expect(res?.status()).toBe(200);
  await expect(page).toHaveURL(/\/$/);
});

test('first visit keeps the page asked for', async ({ page }) => {
  await page.goto('/?tab=allotment');
  await expect(page).toHaveURL(/\/signin\?redirect=%2F%3Ftab%3Dallotment$/);
});

test('legal pages and sign up open directly on a first visit', async ({ page }) => {
  for (const path of ['/terms', '/signup']) {
    await page.goto(path);
    await expect(page, path).toHaveURL(new RegExp(`${path}$`));
  }
});

test('an unknown URL answers 404 on a first visit too', async ({ page }) => {
  const res = await page.goto('/does-not-exist-404-check');
  expect(res?.status()).toBe(404);
  await expect(page).toHaveURL(/\/does-not-exist-404-check$/);
});
