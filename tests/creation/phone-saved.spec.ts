import { expect, test } from '@playwright/test';

const viewer = '10000000-0000-0000-0000-000000000001';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const expires = Math.floor(Date.now() / 1000) + 3600;
const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: viewer, role: 'authenticated', exp: expires })}.test-signature`;
const headers = { Authorization: `Bearer ${token}` };
const backend = 'http://127.0.0.1:54329/rest/v1';

test('phone saved works like the app: tiles, remove with undo, and an up-to-date list after Back', async ({ page, request, context }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like saved page is for phones only.');
  test.setTimeout(120000);
  const errors: string[] = [], ids: string[] = [], prefix = `Saved ${Date.now()}`;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://story-images.example/**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#4a607d"/></svg>' }));
  const user = { id: viewer, aud: 'authenticated', role: 'authenticated', email: 'creator@example.com', app_metadata: { provider: 'email' }, user_metadata: { display_name: 'Test Creator' } };
  await context.addCookies([{ name: 'sb-127-auth-token', value: `base64-${encode({ access_token: token, refresh_token: 'test-refresh', expires_at: expires, expires_in: 3600, token_type: 'bearer', user })}`, domain: 'localhost', path: '/' }]);
  try {
    for (let index = 0; index < 4; index++) {
      const id = crypto.randomUUID(); ids.push(id);
      expect((await request.post(`${backend}/rpc/save_journey`, { headers, data: { payload: { id, title: `${prefix} trip ${index}`, description: 'Tea hills.', destination_slug: 'munnar', traveler_type: 'friends', duration_days: 2, status: 'published', updated_at: null, cover_image_path: 'https://story-images.example/0.png',
        stops: [{ id: crypto.randomUUID(), sequence: 1, name: 'Tea Museum', latitude: 10.095, longitude: 77.06, day_number: 1 }] } } })).ok()).toBe(true);
      expect((await request.post(`${backend}/saved_journeys`, { headers, data: { user_id: viewer, journey_id: id } })).ok()).toBe(true);
    }
    const tile = (index: number) => page.getByRole('link', { name: `Open journey: ${prefix} trip ${index}` });
    const remove = (index: number) => page.getByRole('button', { name: `Remove saved ${prefix} trip ${index}`, exact: true });
    const nav = page.getByRole('navigation', { name: 'Mobile navigation' });
    for (const [width, height] of [[320, 568], [430, 932], [390, 664]]) {
      await page.setViewportSize({ width, height }); await page.goto('/saved');
      await expect(tile(3)).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Saved journeys');
      await expect(page.locator('header[data-site-chrome]')).toBeHidden();
      const box = (await remove(3).boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.waitForTimeout(400);
      await page.screenshot({ path: info.outputPath(`saved-${width}x${height}.png`) });
    }

    // A wrong tap can be undone: the tile stays until the page is left.
    await remove(3).click();
    const undo = page.getByRole('button', { name: `Save ${prefix} trip 3`, exact: true });
    await expect(undo).toBeEnabled(); await expect(tile(3)).toBeVisible();
    const toast = page.getByRole('status').filter({ hasText: `Removed ${prefix} trip 3` });
    await expect(toast).toBeVisible();
    expect((await toast.boundingBox())!.y + (await toast.boundingBox())!.height).toBeLessThanOrEqual((await nav.boundingBox())!.y);
    await page.screenshot({ path: info.outputPath('removed.png') });
    await undo.click(); await expect(remove(3)).toBeEnabled();
    await page.reload(); await expect(remove(3)).toBeVisible();
    await remove(3).click(); await expect(undo).toBeEnabled();
    await page.reload(); await expect(tile(2)).toBeVisible(); await expect(tile(3)).toHaveCount(0);

    // A failed removal keeps the journey saved and says so.
    await page.route(`**/api/journeys/${ids[2]}/actions`, route => route.request().method() === 'POST' ? route.fulfill({ status: 503, json: { error: 'Could not update this journey. Please try again.' } }) : route.continue());
    await remove(2).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Could not update this journey.' })).toBeVisible();
    await expect(remove(2)).toBeEnabled();
    await page.unroute(`**/api/journeys/${ids[2]}/actions`);

    // Removing it on the trip page and going back shows the current list.
    await tile(1).click(); await expect(page).toHaveURL(`/journey/${ids[1]}`);
    await page.getByRole('button', { name: 'Remove journey from Saved' }).click();
    await expect(page.getByText('Removed from saved journeys')).toBeVisible();
    await page.getByRole('button', { name: 'Go back' }).click(); await expect(page).toHaveURL('/saved');
    await expect(tile(2)).toBeVisible(); await expect(tile(1)).toHaveCount(0);

    // Wider screens keep the website layout.
    await page.setViewportSize({ width: 1024, height: 1180 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('For the road ahead.');
    await expect(page.getByTestId('phone-profile-tile').first()).toBeHidden();
    expect(errors).toEqual([]);
  } finally { for (const id of ids) { await request.delete(`${backend}/saved_journeys?user_id=eq.${viewer}&journey_id=eq.${id}`, { headers }); await request.delete(`${backend}/journeys?id=eq.${id}`, { headers }); } }
});
