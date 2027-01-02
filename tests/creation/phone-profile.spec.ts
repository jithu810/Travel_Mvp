import { expect, test, type APIRequestContext, type BrowserContext } from '@playwright/test';

const owner = '10000000-0000-0000-0000-000000000001';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: owner, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.test-signature`;
const headers = { Authorization: `Bearer ${token}` };
const colors = ['#4a7d52', '#7d5a4a', '#4a607d', '#7d734a'];
async function login(context: BrowserContext) {
  const user = { id: owner, aud: 'authenticated', role: 'authenticated', email: 'creator@example.com', app_metadata: { provider: 'email' }, user_metadata: { display_name: 'Test Creator' } };
  await context.addCookies([{ name: 'sb-127-auth-token', value: `base64-${encode({ access_token: token, refresh_token: 'test-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer', user })}`, domain: 'localhost', path: '/' }]);
}
async function seed(request: APIRequestContext, title: string, index: number, status = 'published') {
  const id = crypto.randomUUID();
  const response = await request.post('http://127.0.0.1:54329/rest/v1/rpc/save_journey', { headers, data: { payload: { id, title, description: 'Tea hills.', destination_slug: 'munnar', traveler_type: 'friends', duration_days: 2, status, updated_at: null, cover_image_path: `https://story-images.example/${index % 4}.png`,
    stops: [{ id: crypto.randomUUID(), sequence: 1, name: 'Tea Museum', latitude: 10.095, longitude: 77.06, day_number: 1 }] } } });
  expect(response.ok()).toBe(true);
  return id;
}

test('phone profile works like the app: header card, three-column tiles, drafts and settings', async ({ page, request, context }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like profile is for phones only.');
  test.setTimeout(120000);
  const errors: string[] = [], ids: string[] = [], prefix = `Profile ${Date.now()}`;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://story-images.example/**', route => route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="${colors[Number(/(\d)\.png/.exec(route.request().url())?.[1] || 0)]}"/></svg>` }));
  try {
    for (let index = 0; index < 14; index++) ids.push(await seed(request, `${prefix} trip ${index} with a long title`, index));
    ids.push(await seed(request, `${prefix} secret draft`, 0, 'draft'));
    const tiles = page.getByTestId('phone-profile-tile'), card = page.getByRole('region', { name: 'Traveler profile' });

    // A visitor sees public journeys and support links, never owner controls.
    await page.goto('/profile/creator_a');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Test Creator');
    await expect(page.locator('header[data-site-chrome]')).toBeHidden();
    await expect(card).toContainText('@creator_a'); await expect(card).toContainText('Globetrotter');
    await expect(card.locator('dl > div')).toHaveText([/^Journeys\d+$/, 'Buddies3', 'Followers1284']);
    await expect(page.getByRole('link', { name: `Open journey: ${prefix} trip 13` })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Profile journeys' })).toHaveCount(0);
    await expect(page.getByText(`${prefix} secret draft`)).toHaveCount(0);
    await page.getByLabel('More options').click();
    await expect(page.getByRole('link', { name: 'Privacy Policy' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit Profile' })).toHaveCount(0); await expect(page.getByRole('button', { name: 'Logout' })).toHaveCount(0);
    await page.keyboard.press('Escape'); await expect(page.getByRole('link', { name: 'Privacy Policy' })).toHaveCount(0);

    // The top bar stays while the tiles scroll, and Back returns to the profile.
    await page.mouse.move(180, 400); await page.mouse.wheel(0, 300);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(100);
    expect((await page.getByRole('button', { name: 'Go back' }).boundingBox())!.y).toBeLessThan(20);
    await tiles.nth(6).click(); await expect(page).toHaveURL(/\/journey\//);
    await page.goBack(); await expect(tiles.first()).toBeVisible();

    for (const [width, height] of [[320, 568], [390, 664], [430, 932], [700, 900]]) {
      await page.setViewportSize({ width, height }); await page.goto('/profile/creator_a');
      await expect(tiles.nth(2)).toBeVisible(); // The loading screen is swapped out first.
      const first = (await tiles.nth(0).boundingBox())!, third = (await tiles.nth(2).boundingBox())!;
      expect(first.x).toBe(0); expect(third.y).toBe(first.y); expect(Math.abs(third.x + third.width - width)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.waitForTimeout(400);
      await page.screenshot({ path: info.outputPath(`profile-${width}x${height}.png`) });
    }

    // The owner also gets drafts, editing and Logout.
    await page.setViewportSize({ width: 390, height: 664 });
    await login(context); await page.goto('/profile');
    await expect(page).toHaveURL('/profile/creator_a');
    await page.getByLabel('Account settings').click();
    await expect(page.getByRole('link', { name: 'Edit Profile' })).toHaveAttribute('href', '/profile/edit');
    await expect(page.getByRole('link', { name: 'Request account deletion' })).toBeVisible();
    const logout = page.getByRole('button', { name: 'Logout' });
    const box = (await logout.boundingBox())!, nav = (await page.getByRole('navigation', { name: 'Mobile navigation' }).boundingBox())!;
    expect(box.y + box.height).toBeLessThan(nav.y);
    await page.screenshot({ path: info.outputPath('settings.png') });
    await card.click({ position: { x: 20, y: 90 } }); await expect(logout).toHaveCount(0); // A tap outside closes it.
    await expect(page.getByRole('navigation', { name: 'Profile journeys' }).getByRole('link', { name: 'Saved journeys' })).toHaveAttribute('href', '/saved');
    await page.getByRole('link', { name: 'Drafts', exact: true }).click();
    await expect(page.getByRole('link', { name: `Continue: ${prefix} secret draft` })).toHaveAttribute('href', `/create?draft=${ids.at(-1)}`);
    await expect(tiles).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('drafts.png') });
    await page.getByRole('link', { name: 'Published', exact: true }).click(); await expect(tiles.first()).toBeVisible();

    // Wider screens keep the website layout.
    await page.setViewportSize({ width: 1024, height: 1180 });
    await expect(tiles.first()).toBeHidden(); await expect(page.getByTestId('journey-card').first()).toBeVisible();
    await expect(page.locator('header[data-site-chrome]')).toBeVisible();
    expect(errors).toEqual([]);
  } finally { for (const id of ids) await request.delete(`http://127.0.0.1:54329/rest/v1/journeys?id=eq.${id}`, { headers }); }
});

test('a long bio on a phone is cut short until More is tapped', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like profile is for phones only.');
  const profile = `http://127.0.0.1:54329/rest/v1/profiles?id=eq.${owner}`, bio = `${'Slow trips through tea hills and quiet beaches. '.repeat(5)}Last words.`;
  try {
    expect((await request.patch(profile, { headers, data: { bio } })).ok()).toBe(true);
    await page.setViewportSize({ width: 320, height: 568 }); await page.goto('/profile/creator_a');
    const card = page.getByRole('region', { name: 'Traveler profile' }), summary = card.locator('summary'), height = async () => (await card.boundingBox())!.height;
    await expect(summary).toBeVisible();
    const short = await height();
    await page.screenshot({ path: info.outputPath('bio-short.png') });
    await summary.click(); await expect.poll(height).toBeGreaterThan(short + 50); // All lines show.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('bio-open.png') });
    await summary.click(); await expect.poll(height).toBe(short);
  } finally { await request.patch(profile, { headers, data: { bio: '' } }); }
});

test('a Google name is shown only to its owner until it is saved', async ({ page, request, context }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like profile is for phones only.');
  const profile = `http://127.0.0.1:54329/rest/v1/profiles?id=eq.${owner}`, account = 'http://127.0.0.1:54329/auth/v1/user', heading = page.getByRole('heading', { level: 1 });
  try {
    expect((await request.patch(profile, { headers, data: { display_name: null } })).ok()).toBe(true);
    expect((await request.put(account, { headers, data: { data: { display_name: null, full_name: 'Google Person', name: 'Google Person' } } })).ok()).toBe(true);
    // A visitor gets the username, and the Google name is nowhere in the page.
    await page.goto('/profile/creator_a'); await expect(heading).toHaveText('creator_a');
    await login(context);
    await page.goto('/profile'); await expect(page).toHaveURL('/profile/creator_a');
    await expect(heading).toHaveText('Google Person');
    await expect(page.getByRole('region', { name: 'Traveler profile' })).toContainText('@creator_a');
    // The data for search engines keeps the public name, also on the owner's own page.
    for (const data of await page.locator('script[type="application/ld+json"]').allTextContents()) expect(data).not.toContain('Google Person');
    await page.screenshot({ path: info.outputPath('google-name.png') });
    // Logged out again, it is gone.
    await context.clearCookies(); await page.goto('/profile/creator_a');
    await expect(heading).toHaveText('creator_a'); expect(await page.content()).not.toContain('Google Person');
    // Edit Profile fills it in; Save makes it public.
    await login(context); await page.goto('/profile/edit');
    await expect(page.getByLabel('Display name')).toHaveValue('Google Person');
    await page.getByRole('button', { name: 'Save Profile' }).click(); await expect(page).toHaveURL(/\/profile\/creator_a/);
    await context.clearCookies(); await page.goto('/profile/creator_a'); await expect(heading).toHaveText('Google Person');
  } finally {
    await request.patch(profile, { headers, data: { display_name: 'Test Creator' } });
    await request.put(account, { headers, data: { data: { display_name: 'Test Creator', full_name: null, name: null } } });
  }
});
