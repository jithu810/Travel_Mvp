import { expect, test } from '@playwright/test';

test('email confirmation page tells new users to open the app, without exposing or using the code', async ({ page }, info) => {
  const response = await page.goto('/email-confirmed?code=synthetic-code');
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle('Email confirmation | Journey Buddy');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your email is confirmed');
  await expect(page.getByText('Open the Journey Buddy app and sign in')).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
  await expect(page.locator('article')).not.toContainText('synthetic-code');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('email-confirmed.png') });
});

test('a used or expired link never claims success and still points to sign-in', async ({ page }) => {
  await page.goto('/email-confirmed?error=access_denied&error_code=otp_expired&error_description=synthetic-text');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This link has already been used or has expired');
  await expect(page.getByText('Your email may already be confirmed')).toBeVisible();
  await expect(page.locator('article')).not.toContainText('synthetic-text');
  await expect(page.locator('article').getByRole('link', { name: 'support@journeycreator.site' })).toHaveAttribute('href', 'mailto:support@journeycreator.site');
});
