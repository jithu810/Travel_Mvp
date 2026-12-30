import { expect, test } from '@playwright/test';
import { playTestOpen, testerGroupUrl } from '../src/lib/app-store';

test('tester settings accept only a Google Group link and an explicit "true"', () => {
  const link = 'https://groups.google.com/g/synthetic-testers';
  expect(testerGroupUrl(link)).toBe(link);
  for (const bad of ['', 'not a url', 'http://groups.google.com/g/a', 'https://example.com/g/a', 'https://groups.google.com/', 'https://groups.google.com/g/a/members']) expect(testerGroupUrl(bad)).toBeNull();
  expect(playTestOpen('true')).toBe(true);
  for (const off of ['', 'false', '1']) expect(playTestOpen(off)).toBe(false);
});

test('before the test opens, the tester page takes sign-ups by email and offers no dead Play links', async ({ page }, info) => {
  const response = await page.goto('/test');
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle('Test the app | Journey Buddy');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  const article = page.locator('article');
  await expect(article.getByRole('listitem')).toHaveCount(3);
  await expect(article.getByRole('link', { name: 'Email us to join' })).toHaveAttribute('href', /^mailto:hello@journeycreator\.site/);
  await expect(article.getByText('Opening soon.')).toHaveCount(2);
  await expect(article.locator('a[href*="play.google.com"]')).toHaveCount(0);
  await expect.poll(() => article.locator('img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('tester-page.png'), fullPage: true });
});
