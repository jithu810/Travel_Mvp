import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';

// Synthetic users and pictures only; nothing leaves this machine.
const owner = '10000000-0000-0000-0000-000000000001';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: owner, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.test-signature`;
const profile = `http://127.0.0.1:54329/rest/v1/profiles?id=eq.${owner}`;
const googlePicture = 'https://pictures.example/google.png';
const square = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="${color}"/></svg>`;

const tab = (page: Page) => page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link').last();
const picture = (page: Page) => tab(page).locator('img');
async function login(context: BrowserContext, metadata: Record<string, unknown> = {}) {
  const user = { id: owner, aud: 'authenticated', role: 'authenticated', email: 'creator@example.com', app_metadata: { provider: 'email' }, user_metadata: { display_name: 'Test Creator', ...metadata } };
  await context.addCookies([{ name: 'sb-127-auth-token', value: `base64-${encode({ access_token: token, refresh_token: 'test-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer', user })}`, domain: 'localhost', path: '/' }]);
}
async function setAvatar(request: APIRequestContext, avatar_path: string | null) {
  expect((await request.patch(profile, { headers: { Authorization: `Bearer ${token}` }, data: { avatar_path } })).ok()).toBe(true);
}
async function expectIcon(page: Page, label = 'Account') {
  await expect(tab(page)).toHaveText(label);
  await page.waitForLoadState('networkidle');
  await expect(tab(page).locator('svg')).toBeVisible();
  await expect(picture(page)).toHaveCount(0);
}
async function expectPicture(page: Page, src: string | RegExp) {
  await expect(picture(page)).toHaveAttribute('src', src);
  await expect(tab(page).locator('svg')).toHaveCount(0);
  const box = (await picture(page).boundingBox())!;
  expect([Math.round(box.width), Math.round(box.height)]).toEqual([24, 24]);
  await expect(tab(page)).toHaveAccessibleName('Account');
}

test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'The bottom bar is for phones and upright tablets.');
  await page.route(/^https?:\/\/(?!(localhost|127\.0\.0\.1)[:/])/, route => route.abort());
});
test.afterEach(async ({ request }, info) => { if (info.project.name === 'mobile') await setAvatar(request, null); });

test('logged out and without a picture, the tab keeps the icon', async ({ page, context }) => {
  await page.goto('/explore');
  await expectIcon(page, 'Login');
  await login(context);
  await page.reload();
  await expectIcon(page);
});

test('the own picture is shown, loads once while moving between tabs and fits small phones', async ({ page, context, request }, info) => {
  await setAvatar(request, `profile-avatars/${owner}/first.png`);
  await login(context, { avatar_url: googlePicture });
  let images = 0;
  await page.route(/\/storage\/v1\/object\/sign\/profile-avatars\/.*token=/, route => { images++; return route.fulfill({ contentType: 'image/svg+xml', body: square('#c2410c') }); });
  for (const [width, height] of [[320, 568], [390, 664]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/explore');
    await expectPicture(page, /profile-avatars\/.*first\.png/);
    await page.screenshot({ path: info.outputPath(`picture-${width}.png`) });
  }
  expect(images).toBe(2); // One for each full page load.
  const nav = page.getByRole('navigation', { name: 'Mobile navigation' });
  await nav.getByRole('link', { name: 'Create Journey' }).click(); await expect(page).toHaveURL(/\/create/);
  await nav.getByRole('link', { name: 'Search' }).click(); await expect(page).toHaveURL(/\/explore/);
  await expectPicture(page, /first\.png/);
  expect(images).toBe(2);
});

test('a Google picture is used without an own picture, and without sending the page address', async ({ page, context }) => {
  await login(context, { avatar_url: googlePicture });
  let referer: string | undefined = 'not requested';
  await page.route(googlePicture, async route => { referer = (await route.request().allHeaders()).referer; await route.fulfill({ contentType: 'image/svg+xml', body: square('#2563eb') }); });
  await page.goto('/explore');
  await expectPicture(page, googlePicture);
  expect(referer).toBeUndefined();
});

test('an unsafe or broken picture falls back to the icon', async ({ page, context }) => {
  await login(context, { avatar_url: 'http://pictures.example/plain.png' });
  await page.goto('/explore');
  await expectIcon(page);
  await login(context, { avatar_url: googlePicture }); // Aborted by the block on other hosts.
  const failed = page.waitForEvent('requestfailed', request => request.url() === googlePicture);
  await page.reload(); await failed;
  await expectIcon(page);
});

test('saving a new picture updates the tab without a reload, and logging out removes it', async ({ page, context }) => {
  await login(context);
  await page.goto('/profile/edit');
  await expectIcon(page);
  await page.evaluate(() => { (window as unknown as { kept: boolean }).kept = true; });
  const png = await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64; canvas.getContext('2d')!.fillRect(0, 0, 64, 64); return canvas.toDataURL('image/png').split(',')[1]; });
  await page.locator('input[type="file"]').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await expect(page.getByText('Avatar uploaded. Save your profile to use it.')).toBeVisible();
  await expect(picture(page)).toHaveCount(0);
  await page.getByRole('button', { name: /save/i }).click();
  await expect(page).toHaveURL(/\/profile\/creator_a/);
  await expectPicture(page, new RegExp(`profile-avatars/${owner}/`));
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
  await page.getByLabel('Account settings').click();
  await page.getByRole('button', { name: 'Logout' }).click();
  await expect(tab(page)).toHaveText('Login');
  await expect(picture(page)).toHaveCount(0);
});
