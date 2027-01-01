import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { mockNavigationMap } from '../fixtures/navigation-map';

// Search > open a result > swipe up or down through the results. Synthetic data only.
const owner = '10000000-0000-0000-0000-000000000001', fixture = 'http://127.0.0.1:54329';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: owner, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.test-signature`;
const headers = { Authorization: `Bearer ${token}` };
const seeded: string[] = [];

async function seed(request: APIRequestContext, title: string) {
  const id = crypto.randomUUID();
  const response = await request.post(`${fixture}/rest/v1/rpc/save_journey`, { headers, data: { payload: { id, title, description: 'Tea hills.', destination_slug: 'munnar', traveler_type: 'solo', duration_days: 1, status: 'published', updated_at: null, cover_image_path: '/images/munnar.jpg',
    stops: ['Tea Museum', 'Echo Point'].map((name, index) => ({ id: crypto.randomUUID(), sequence: index + 1, name, description: `Notes for ${name}.`, latitude: 10.09 + index * 0.02, longitude: 77.06 + index * 0.02, photo_path: null, rating: null, day_number: 1 })) } } });
  expect(response.ok()).toBe(true);
  seeded.push(id);
}
const card = (page: Page) => page.getByTestId('phone-stop-card');
const title = (page: Page) => page.locator('[data-phone-screen]').getByRole('heading', { level: 1 });
/** A real finger: the browser may take the touch for scrolling, which a mouse never shows. */
async function touch(page: Page, dx: number, dy: number, whileHeld?: () => Promise<void>) {
  const box = (await card(page).boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2;
  const client = await page.context().newCDPSession(page);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let step = 1; step <= 8; step++) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * step / 8, y: y + dy * step / 8 }] });
  await whileHeld?.();
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await client.detach();
}
async function openSearch(page: Page, request: APIRequestContext, count: number) {
  const prefix = `Swipe ${crypto.randomUUID().slice(0, 8)}`;
  for (let index = 0; index < count; index++) await seed(request, `${prefix} trip ${index}`);
  await page.goto(`/explore?q=${encodeURIComponent(prefix)}`);
  const tiles = page.getByTestId('phone-journey-tile');
  await expect(tiles).toHaveCount(count);
  return { tiles, titles: await tiles.locator('strong').allTextContents() };
}

test.beforeEach(async ({ page, context }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like journey page is for phones only.');
  test.setTimeout(120000);
  await context.route(/^https?:\/\/(?!(localhost|127\.0\.0\.1)[:/])/, route => route.abort());
  await mockNavigationMap(page);
});
test.afterEach(async ({ request }) => { for (const id of seeded.splice(0)) await request.delete(`${fixture}/rest/v1/journeys?id=eq.${id}`, { headers }); });

test('swiping up and down goes through the search results, and Back returns to Search', async ({ page, request }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const { tiles, titles } = await openSearch(page, request, 3);
  await tiles.first().click();
  await expect(title(page)).toHaveText(titles[0]);
  await expect(page.getByText('Swipe up or down for more journeys')).toBeVisible();
  await page.screenshot({ path: info.outputPath('hint.png') });

  await touch(page, 0, 120);
  await expect(page.getByText('First journey in these results')).toBeVisible();
  await touch(page, 0, -40); // Too short: nothing opens.
  await touch(page, -120, 0); // Sideways still changes the stop.
  await expect(page.getByText('Stop 2 of 2')).toBeVisible();
  await expect(title(page)).toHaveText(titles[0]);

  await touch(page, 0, -120);
  await expect(title(page)).toHaveText(titles[1]);
  await expect(page.getByRole('dialog')).toHaveCount(0); // A swipe never opens the story.
  await expect(page.getByText('Stop 1 of 2')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Journey map' })).toBeVisible(); // It waits until the swiping stops.
  await page.getByRole('button', { name: 'Next journey' }).press('Enter'); // The screen reader way.
  await expect(title(page)).toHaveText(titles[2]);
  await touch(page, 0, -120);
  await expect(page.getByText('End of these results')).toBeVisible();
  await page.screenshot({ path: info.outputPath('end.png') });
  await touch(page, 0, 120);
  await expect(title(page)).toHaveText(titles[1]);

  await page.goBack();
  await expect(page).toHaveURL(/\/explore\?q=/);
  await expect(tiles).toHaveCount(3);
  expect(errors).toEqual([]);
});

test('no swiping between journeys outside Search, in a picked trip, or on a screen that scrolls', async ({ page, request }) => {
  const { tiles, titles } = await openSearch(page, request, 2);
  await tiles.first().click();
  await expect(title(page)).toHaveText(titles[0]);
  const next = page.getByRole('button', { name: 'Next journey' });
  await expect(next).toBeAttached();
  await expect(card(page)).toHaveCSS('touch-action', 'none');

  await page.setViewportSize({ width: 390, height: 430 }); // Too short for the whole page: up and down scroll it.
  await expect(card(page)).toHaveCSS('touch-action', 'pan-y');
  await page.setViewportSize({ width: 390, height: 664 });
  await expect(card(page)).toHaveCSS('touch-action', 'none');

  await page.getByRole('button', { name: 'Remix', exact: true }).click();
  await expect(next).toHaveCount(0);
  await page.getByRole('dialog').getByRole('button', { name: /^Pick stops for this trip/ }).click();
  await page.getByRole('button', { name: 'Select Tea Museum', exact: true }).click();
  await page.getByRole('button', { name: 'Discard Echo Point', exact: true }).click();
  await page.getByRole('button', { name: 'See my trip' }).click();
  await expect(page.getByText('Your trip · 1 of 2 stops')).toBeVisible();
  await expect(next).toHaveCount(0);
  await touch(page, 0, -120);
  await expect(title(page)).toHaveText(titles[0]);

  // The same journey from a plain link, even with results remembered in this tab.
  await page.goto(new URL(page.url()).pathname);
  await expect(title(page)).toHaveText(titles[0]);
  await expect(card(page)).toHaveCSS('touch-action', 'pan-y');
  await expect(next).toHaveCount(0);
});

test('with reduced motion the next journey opens without sliding', async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { tiles, titles } = await openSearch(page, request, 2);
  await tiles.first().click();
  await expect(card(page)).toHaveCSS('touch-action', 'none');
  await touch(page, 0, -120);
  await expect(title(page)).toHaveText(titles[1]);
});

test('a journey passed by quickly never creates its map, even when the next one is slow to open', async ({ page, request }) => {
  await page.addInitScript(() => {
    const counter = window as unknown as { maps: number };
    counter.maps = 0;
    new MutationObserver(changes => { for (const change of changes) for (const node of change.addedNodes) if (node instanceof Element && node.matches('.mapboxgl-canvas-container')) counter.maps++; }).observe(document, { childList: true, subtree: true });
  });
  const maps = () => page.evaluate(() => (window as unknown as { maps: number }).maps);
  const { tiles, titles } = await openSearch(page, request, 4);
  await tiles.first().click();
  await expect(title(page)).toHaveText(titles[0]);
  await expect.poll(maps).toBe(1);
  await expect(card(page)).toHaveCSS('touch-action', 'none');
  // Slower than the wait for the map: the page being left is still there when that wait would end.
  await page.route(url => url.pathname.startsWith('/journey/') && url.searchParams.has('_rsc'), async route => { await new Promise(resolve => setTimeout(resolve, 1400)); await route.continue(); });
  for (const next of [1, 2, 3]) {
    await touch(page, 0, -120, next === 2 ? () => page.waitForTimeout(1400) : undefined); // One slow finger.
    await expect(title(page)).toHaveText(titles[next]);
    await expect(card(page)).toHaveCSS('touch-action', 'none');
  }
  // A swipe that springs back: no map while the finger is down, and it does come afterwards.
  await touch(page, 0, -40, async () => { await page.waitForTimeout(1400); expect(await maps()).toBe(1); });
  await expect.poll(maps).toBe(2); // The first journey and the one the swiping stopped at.
  await page.waitForTimeout(1400);
  expect(await maps()).toBe(2);
});
