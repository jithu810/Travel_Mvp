import { expect, test, type Page } from '@playwright/test';

const sizes = [[320, 568], [360, 640], [390, 664], [430, 932]];
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test('phone login, sign-up and confirmation look like the app and stay usable', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like login is for phones only.');
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const nav = page.getByRole('navigation', { name: 'Mobile navigation' });
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.goto('/login');
    await expect(page.locator('header[data-site-chrome]')).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Welcome back.' })).toBeVisible();
    await expect(page.getByLabel('Email', { exact: true })).toHaveCount(1);
    const submit = (await page.getByRole('button', { name: 'Log in', exact: true }).boundingBox())!;
    expect(submit.y + submit.height).toBeLessThanOrEqual((await nav.boundingBox())!.y);
    const back = (await page.getByRole('button', { name: 'Go back' }).boundingBox())!;
    expect(Math.min(back.width, back.height)).toBeGreaterThanOrEqual(44);
    expect(await fits(page)).toBe(true);
    await shot(`login-${width}`);

    await page.getByRole('button', { name: 'New to Journey? Sign up' }).click();
    await expect(page.getByRole('heading', { name: 'Create an account.' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Welcome back.' })).toBeHidden();
    await expect(page.locator('form').getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', '/terms');
    expect(await fits(page)).toBe(true);
    await shot(`signup-${width}`);
    // The last link can be scrolled clear of the tab bar.
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    const last = (await page.getByRole('link', { name: 'Continue Exploring' }).boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual((await nav.boundingBox())!.y);

    for (const path of ['/confirm-email?token_hash=pkce_synthetic-token', '/confirm-email', '/email-confirmed', '/email-confirmed?error=access_denied']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('header[data-site-chrome]')).toBeHidden();
      expect(await fits(page)).toBe(true);
      await shot(`${path.replace(/\W+/g, '-')}-${width}`);
    }
  }

  await page.goto('/explore'); await page.goto('/login');
  await page.getByRole('button', { name: 'Go back' }).click();
  await expect(page).toHaveURL(/\/explore$/);
  expect(errors).toEqual([]);
});

test('password reset pages and sign-up fit phones and a portrait tablet', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'Touch layouts only.');
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/auth/v1/recover**', route => route.fulfill({ status: route.request().method() === 'OPTIONS' ? 204 : 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, ...(route.request().method() === 'OPTIONS' ? {} : { json: {} }) }));
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
  for (const [width, height] of [[320, 568], [390, 664], [834, 1112]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/login');
    // The link sits between the field and the button, and is easy to tap.
    const forgot = (await page.getByRole('link', { name: 'Forgot password?' }).boundingBox())!;
    const field = (await page.getByLabel('Password', { exact: true }).boundingBox())!;
    const submit = (await page.getByRole('button', { name: 'Log in', exact: true }).boundingBox())!;
    expect(forgot.y).toBeGreaterThanOrEqual(field.y + field.height);
    expect(forgot.y + forgot.height).toBeLessThanOrEqual(submit.y);
    expect(forgot.height).toBeGreaterThanOrEqual(44);
    expect(await fits(page)).toBe(true);
    await shot(`login-forgot-${width}`);

    await page.getByRole('button', { name: 'New to Journey? Sign up' }).click();
    await page.getByLabel('Password', { exact: true }).fill('violet-Harbor-42-mantle');
    await page.getByLabel('Confirm password', { exact: true }).fill('violet');
    await page.getByRole('button', { name: 'Show passwords' }).click();
    expect(await fits(page)).toBe(true);
    await shot(`signup-filled-${width}`);
    await page.getByLabel('Confirm password', { exact: true }).fill('violet-Harbor-42-mantle');
    await shot(`signup-matched-${width}`);

    await page.goto('/forgot-password');
    await expect(page.getByRole('button', { name: 'Send reset link' })).toBeVisible();
    expect(await fits(page)).toBe(true);
    await shot(`forgot-${width}`);
    await page.getByLabel('Email', { exact: true }).fill('reset@example.test');
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.locator('article').getByRole('status')).toBeVisible();
    expect(await fits(page)).toBe(true);
    await shot(`forgot-sent-${width}`);

    await page.goto('/reset-password#token_hash=synthetic-token');
    await page.getByLabel('New password', { exact: true }).fill('violet-Harbor-42-mantle');
    await page.getByLabel('Confirm password', { exact: true }).fill('violet-Harbor');
    await page.getByRole('button', { name: 'Save password' }).click();
    await expect(page.locator('article').getByRole('alert')).toBeVisible();
    expect(await fits(page)).toBe(true);
    await shot(`reset-${width}`);

    await page.goto('/reset-password');
    await expect(page.getByRole('link', { name: 'Send a new link' })).toBeVisible();
    expect(await fits(page)).toBe(true);
    await shot(`reset-invalid-${width}`);
  }
  expect(errors).toEqual([]);
});

test('phone login pop-up fills the screen like the app',async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like login is for phones only.');
  await page.goto('/journey/demo-goa-couple');
  await page.getByRole('button', { name: 'Save journey' }).click();
  const dialog = page.getByRole('dialog', { name: 'Log in to continue' });
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!, view = page.viewportSize()!;
  expect(box).toEqual({ x: 0, y: 0, width: view.width, height: view.height });
  await page.screenshot({ path: info.outputPath('dialog-login.png') });
  await dialog.getByRole('button', { name: 'New to Journey? Sign up' }).click();
  await page.screenshot({ path: info.outputPath('dialog-signup.png') });
  await dialog.getByRole('button', { name: 'Close login' }).click();
  await expect(dialog).toHaveCount(0);
});

test('wide screens keep the website login', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Wide screens only.');
  await page.goto('/login');
  await expect(page.locator('header[data-site-chrome]')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Welcome back.' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Go back' })).toBeHidden();
  await page.screenshot({ path: info.outputPath('wide-login.png') });
  await page.getByRole('button', { name: 'New to Journey? Sign up' }).click();
  await expect(page.locator('form').getByText('By continuing you agree')).toBeHidden();
  await page.screenshot({ path: info.outputPath('wide-signup.png') });
});
