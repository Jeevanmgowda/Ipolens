import { test, expect, type Page } from '@playwright/test';
import { totpCode, totpStep } from '../src/lib/security/totp';

/**
 * Signed-in flows in a real browser against a real database. They create their own throwaway
 * accounts, so they only run where that is wanted: set E2E_WITH_DATABASE=1 (CI does).
 */
test.skip(process.env.E2E_WITH_DATABASE !== '1', 'needs a disposable database');

const PASSWORD = 'Correct-Horse-7421';

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([{ name: 'ipolens_visited', value: '1', url: baseURL! }]);
});

async function signUp(page: Page): Promise<string> {
  const email = `e2e-${crypto.randomUUID()}@example.com`;
  // Its own address per test, as separate people would have, so parallel tests do not share a rate limit.
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}` });
  const res = await page.request.post('/api/auth/signup', {
    headers: { 'x-forwarded-for': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` },
    data: { name: 'E2E Person', email, password: PASSWORD, termsAccepted: true },
  });
  expect(res.status(), await res.text()).toBe(200);
  return email;
}

async function signIn(page: Page, email: string) {
  await page.goto('/signin');
  await page.getByLabel('Email Address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: 'Sign In' }).click();
}

test('two-factor sign-in: turn on, sign in with a code and a recovery code, turn off', async ({ page }) => {
  const email = await signUp(page);
  await page.goto('/settings');
  const card = page.locator('#two-factor');
  await card.getByRole('button', { name: 'Turn on' }).click();
  await expect(card.getByRole('img', { name: /QR code/ })).toBeVisible();
  const uri = await card.getByRole('link', { name: 'Open your authenticator app' }).getAttribute('href');
  const secret = new URL(uri!).searchParams.get('secret')!;

  await card.getByLabel('6-digit code').fill('000000');
  await card.getByRole('button', { name: 'Turn on' }).click();
  await expect(card.getByRole('alert')).toContainText('not right');

  // The previous step's code is still accepted and leaves the current one for signing in.
  await card.getByLabel('6-digit code').fill(totpCode(secret, totpStep(Date.now()) - 1));
  await card.getByRole('button', { name: 'Turn on' }).click();
  await expect(card.getByText('Save your recovery codes')).toBeVisible();
  const codes = await card.getByRole('listitem').allTextContents();
  expect(codes).toHaveLength(10);

  await page.context().clearCookies({ name: 'ipolens_session' });
  await signIn(page, email);
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  expect((await page.request.get('/api/auth/me')).status()).toBe(401);
  await page.getByLabel('Authenticator or recovery code').fill(totpCode(secret, totpStep(Date.now()) + 1));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).toHaveURL(/\/$/);
  expect((await page.request.get('/api/auth/me')).status()).toBe(200);

  await page.context().clearCookies({ name: 'ipolens_session' });
  await signIn(page, email);
  await page.getByLabel('Authenticator or recovery code').fill(codes[0]);
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto('/settings');
  await expect(card).toContainText('9 recovery codes left');
  await card.getByRole('button', { name: 'Turn off' }).click();
  await card.getByLabel('Authenticator or recovery code').fill(codes[1]);
  await card.getByRole('button', { name: 'Turn off' }).click();
  await expect(card.getByRole('button', { name: 'Turn on' })).toBeVisible();
});

test('removing a PAN can be undone, and is final once the undo window closes', async ({ page }) => {
  await signUp(page);
  await page.goto('/?tab=pans');
  await page.getByRole('button', { name: /Add First Family PAN/ }).click();
  await page.getByLabel('Investor Full Name').fill('Asha');
  await page.getByLabel(/Permanent Account Number/).fill('ABCDE1234F');
  await page.getByRole('button', { name: 'Register Profile' }).click();

  const remove = page.getByRole('button', { name: "Remove Asha's PAN profile" });
  await remove.click();
  await expect(remove).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(remove).toBeVisible();
  expect((await (await page.request.get('/api/pans')).json()).data).toHaveLength(1);

  await remove.click();
  await expect.poll(async () => (await (await page.request.get('/api/pans')).json()).data.length, { timeout: 12_000 }).toBe(0);
  await expect(remove).toHaveCount(0);
});

test('a delete still goes through when the page is left during the undo window', async ({ page }) => {
  await signUp(page);
  const pan = await page.request.post('/api/pans', { data: { name: 'Ravi', relationship: 'Self', pan: 'PQRSX5678K' } });
  expect(pan.status()).toBe(200);
  await page.goto('/?tab=pans');
  await page.getByRole('button', { name: "Remove Ravi's PAN profile" }).click();
  await page.goto('/terms');
  await expect.poll(async () => (await (await page.request.get('/api/pans')).json()).data.length, { timeout: 4000 }).toBe(0);
});

test('watchlist: remove and undo', async ({ page }) => {
  await signUp(page);
  await page.request.post('/api/market/watchlist', { data: { symbol: 'SWIGGY', action: 'add' } });
  await page.goto('/?tab=watchlist');
  const star = page.getByRole('button', { name: 'Remove SWIGGY from watchlist' });
  await star.click();
  await expect(star).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(star).toBeVisible();
});
