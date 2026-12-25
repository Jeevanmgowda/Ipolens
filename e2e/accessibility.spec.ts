import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';

/** WCAG 2.1 A/AA checks that a tool can make, in both colour modes. */

const PAGES = ['/', '/?tab=allotment', '/?tab=analyst', '/live-market', '/signin', '/signup', '/settings', '/terms', '/contact'];

for (const mode of ['dark', 'light']) {
  for (const path of PAGES) {
    test(`${path} has no accessibility violations (${mode})`, async ({ page, context, baseURL }) => {
      await context.addCookies([
        { name: 'ipolens_visited', value: '1', url: baseURL! },
        { name: 'ipolens-mode', value: mode, url: baseURL! },
      ]);
      await page.goto(path);
      await page.locator('footer').waitFor();
      await page.locator('main .animate-pulse').first().waitFor({ state: 'detached' });
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.slice(0, 6).map((n) => `${n.target} ${n.any[0]?.message ?? ''}`).join(' | ')}`)).toEqual([]);
    });
  }
}
