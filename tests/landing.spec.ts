import { expect, test } from '@playwright/test';
import { playStoreUrl } from '../src/lib/app-store';

test('Play Store link accepts only a Google Play app page', () => {
  const link = 'https://play.google.com/store/apps/details?id=com.sree8100.journeycreatormobile';
  expect(playStoreUrl(link)).toBe(link);
  for (const bad of ['', 'not a url', 'http://play.google.com/store/apps/details?id=a', 'https://example.com/store/apps/details?id=a', 'https://play.google.com/store/apps/details']) expect(playStoreUrl(bad)).toBeNull();
});

test('landing page recruits testers, walks the sample trip and leads to discovery', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Take a trip someone already loved.');
  await expect(page.getByRole('link', { name: 'Become an early tester' })).toHaveAttribute('href', /^mailto:/);
  await expect(page.getByRole('link', { name: 'Get it on Google Play' })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Top Station' }).click();
  await expect(page.getByRole('button', { name: 'Top Station' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: 'Top Station' })).toBeVisible();
  for (const image of await page.locator('img').all()) { await image.scrollIntoViewIfNeeded(); await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0); }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('landing.png'), fullPage: true });
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Explore journeys' }).click();
  await expect(page).toHaveURL('/discover');
  // Phones show the app-like Home (phone-home.spec.ts); a touch tablet keeps the website sections.
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 1024, height: 1180 });
  await expect(page.getByRole('link', { name: 'Journey home' })).toBeVisible();
  await page.getByRole('link', { name: 'Get the app' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Take a trip someone already loved.');
  expect(errors).toEqual([]);
});
