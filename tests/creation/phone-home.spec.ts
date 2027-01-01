import { expect, test, type APIRequestContext } from '@playwright/test';
import { walkLegs, walkPosition } from '../../src/lib/discovery/globe-walk';
import { arcCopies, arcMiddle, nearestSheet, sheetHeights } from '../../src/lib/discovery/phone-home';

const owner = '10000000-0000-0000-0000-000000000001';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: owner, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.test-signature`;
const headers = { Authorization: `Bearer ${token}` };
const trips = [
  ['Munnar tea hills', 'munnar', [['Tea Museum', 10.095, 77.06], ['Mattupetty Dam', 10.106, 77.124], ['Top Station', 10.123, 77.245]]],
  ['Alleppey backwaters', 'kochi', [['Alappuzha Beach', 9.493, 76.318], ['Vembanad Lake', 9.6, 76.4]]],
  ['Varkala cliff walk', 'varkala', [['North Cliff', 8.742, 76.7]]],
  ['Goa slow weekend with a considerably longer journey title', 'goa', [['Candolim Beach', 15.518, 73.762], ['Fort Aguada', 15.492, 73.773]]],
] as const;
async function seed(request: APIRequestContext) {
  const ids: string[] = [];
  for (const [title, slug, stops] of trips) {
    const id = crypto.randomUUID(); ids.push(id);
    const response = await request.post('http://127.0.0.1:54329/rest/v1/rpc/save_journey', { headers, data: { payload: { id, title, description: '', destination_slug: slug, traveler_type: 'friends', duration_days: 2, status: 'published', updated_at: null, cover_image_path: `/images/${slug}.jpg`,
      stops: stops.map(([name, latitude, longitude], index) => ({ id: crypto.randomUUID(), sequence: index + 1, name, description: '', latitude, longitude, photo_path: null, rating: null, day_number: 1 })) } } });
    expect(response.ok()).toBe(true);
  }
  return ids;
}

test('wheel and sheet geometry stay in range', () => {
  for (const count of [1, 2, 4, 9, 24]) { expect(arcCopies(count) % 2).toBe(1); expect(arcMiddle(count) % count).toBe(0); }
  const heights = sheetHeights(844, 154, 64);
  expect(heights).toEqual({ peek: 198, collapsed: 420, expanded: 756 });
  expect(nearestSheet(heights, 230)).toBe('peek'); expect(nearestSheet(heights, 700)).toBe('expanded');
  const short = sheetHeights(320, 86, 64);
  expect(short.expanded).toBeLessThanOrEqual(320 - 64);
});

test('Buddy walks from stop to stop on the globe', () => {
  const at = (longitude: number, latitude: number) => ({ coordinates: [longitude, latitude] as [number, number] });
  const legs = walkLegs([at(77, 10), at(77, 10), at(78, 11), at(76, 11)]);
  expect(legs.map(leg => [leg.to, leg.right])).toEqual([[2, true], [3, false]]); // Two stops at one place are one stop.
  expect(walkPosition(legs[0], 0)).toEqual([77, 10]); expect(walkPosition(legs[0], 2)[0]).toBeCloseTo(78);
  const [dateLine] = walkLegs([at(179, 0), at(-179, 0)]);
  expect(dateLine.right).toBe(true); expect(dateLine.path.at(-1)![0]).toBeCloseTo(181);
  expect(walkLegs([at(77, 10)])).toEqual([]);
});

test('stop photos are given for published journeys only', async ({ request }, info) => {
  test.skip(info.project.name !== 'mobile', 'One run is enough.');
  const id = crypto.randomUUID(), stop = crypto.randomUUID(), photo = `journey-media/${owner}/${id}/stops/${stop}/${crypto.randomUUID()}.full-v1.jpg`;
  const save = (status: string) => request.post('http://127.0.0.1:54329/rest/v1/rpc/save_journey', { headers, data: { payload: { id, title: 'Photo trip', description: '', destination_slug: 'goa', traveler_type: 'friends', duration_days: 1, status, updated_at: null, cover_image_path: '/images/goa.jpg',
    stops: [{ id: stop, sequence: 1, name: 'Beach', description: '', latitude: 15.5, longitude: 73.7, photo_path: photo, rating: null, day_number: 1 }] } } });
  try {
    expect((await save('published')).ok()).toBe(true);
    const body = await (await request.get(`/api/journeys/${id}/photos`)).json();
    expect(Object.keys(body.photos)).toEqual([stop]); expect(body.photos[stop]).toContain('/object/sign/journey-media/');
    await request.delete(`http://127.0.0.1:54329/rest/v1/journeys?id=eq.${id}`, { headers });
    expect((await save('draft')).ok()).toBe(true);
    expect(await (await request.get(`/api/journeys/${id}/photos`)).json()).toEqual({ photos: {} });
    expect((await request.get('/api/journeys/nope/photos')).status()).toBe(400);
  } finally { await request.delete(`http://127.0.0.1:54329/rest/v1/journeys?id=eq.${id}`, { headers }); }
});

test('phone Home works like the app: globe, search, card wheel and pull-up sheet', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like Home is for phones only.');
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const ids = await seed(request);
  try {
    await page.goto('/discover');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Explore journeys');
    await expect(page.getByText('Where will your')).toBeHidden();
    await expect(page.getByRole('link', { name: 'Login / Profile' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Get the app' })).toHaveAttribute('href', '/');
    // The page itself never scrolls and the sheet's cards stay above the menu.
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const wheel = page.getByRole('list', { name: 'Recently shared journeys' });
    const newest = wheel.getByRole('link', { name: /^Open journey: Goa slow weekend/ });
    await expect(newest).toBeInViewport({ ratio: 0.9 });
    const menu = (await page.getByRole('navigation', { name: 'Mobile navigation' }).boundingBox())!, card = (await newest.boundingBox())!;
    expect(card.y + card.height).toBeLessThan(menu.y);
    expect(Math.abs(card.x + card.width / 2 - page.viewportSize()!.width / 2)).toBeLessThan(3);
    await expect.poll(() => page.getByTestId('phone-globe').getAttribute('data-state'), { timeout: 25000 }).toMatch(/ready|unconfigured|error/);
    await page.screenshot({ path: info.outputPath('home.png') });

    // Tapping a side card centres it and shows the journey on the globe; tapping it again opens the story.
    const next = wheel.getByRole('link', { name: /^Open journey: Varkala cliff walk/ });
    const side = (await next.boundingBox())!;
    await page.touchscreen.tap(side.x + 20, side.y + side.height / 2);
    await expect(page.getByText('Tap a stop to open Varkala cliff walk')).toBeVisible();
    await expect(page).toHaveURL('/discover');
    const munnar = wheel.locator('li:not([aria-hidden]) a', { hasText: 'Alleppey backwaters' });
    const again = (await munnar.boundingBox())!;
    await page.touchscreen.tap(again.x + 20, again.y + again.height / 2);
    await expect(page.getByText('Tap a stop to open Alleppey backwaters')).toBeVisible();
    await page.waitForTimeout(4500);
    if (await page.getByTestId('phone-globe').getAttribute('data-state') === 'ready') {
      // The trip's photo pin must be in the open part of the globe, not under the sheet or search bar.
      const pin = (await page.getByRole('button', { name: 'Open Alleppey backwaters from the globe' }).boundingBox())!;
      const sheetTop = (await page.getByRole('button', { name: 'Expand journeys' }).boundingBox())!.y;
      expect(pin.y).toBeGreaterThan(64); expect(pin.y + pin.height).toBeLessThan(sheetTop);
      expect(pin.x).toBeGreaterThanOrEqual(0); expect(pin.x + pin.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    }
    await page.screenshot({ path: info.outputPath('located.png') });
    await page.getByRole('button', { name: 'Clear located journey' }).click();
    await expect(page.getByText('Journeys from our global community')).toBeVisible();

    await page.getByRole('button', { name: 'Expand journeys' }).click();
    const tile = page.getByRole('link', { name: /^Open journey: Munnar tea hills/ });
    await expect(tile).toBeVisible();
    await page.waitForTimeout(500);
    await page.screenshot({ path: info.outputPath('expanded.png') });
    const collapse = page.getByRole('button', { name: 'Collapse journeys' });
    const grip = (await collapse.boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + 20); await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2, page.viewportSize()!.height - 120, { steps: 8 }); await page.mouse.up();
    await expect(page.locator('div[inert]').getByRole('list', { name: 'Recently shared journeys', includeHidden: true })).toHaveCount(1); // Locked while only the handle is showing.
    await expect(page.locator('div[inert]')).toHaveCSS('opacity', '0');
    await page.waitForTimeout(400);
    await page.screenshot({ path: info.outputPath('peek.png') });
    await page.getByRole('button', { name: 'Expand journeys' }).click(); // Handle only -> cards.
    await expect(page.locator('div[inert]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Expand journeys' }).click(); // Cards -> full list.
    await page.getByRole('link', { name: /^Open journey: Munnar tea hills/ }).click();
    await expect(page).toHaveURL(`/journey/${ids[0]}`);

    for (const [width, height] of [[320, 568], [360, 640], [430, 932]]) {
      await page.setViewportSize({ width, height }); await page.goto('/discover');
      await expect(newest).toBeInViewport({ ratio: 0.9 });
      const box = (await newest.boundingBox())!, bar = (await page.getByRole('navigation', { name: 'Mobile navigation' }).boundingBox())!;
      expect(box.y + box.height).toBeLessThan(bar.y);
      await expect(page.getByRole('link', { name: 'Get the app' })).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('link', { name: 'Start your own journey' })).toHaveCount(height >= 740 ? 1 : 0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: info.outputPath(`home-${width}.png`) });
    }
    expect(errors).toEqual([]);
  } finally { for (const id of ids) await request.delete(`http://127.0.0.1:54329/rest/v1/journeys?id=eq.${id}`, { headers }); }
});

test('upright tablets get the app-like pages; sideways they keep the website layout', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'mobile', 'One run is enough.');
  const ids = await seed(request);
  try {
    const menu = page.getByRole('navigation', { name: 'Mobile navigation' });
    for (const [width, height] of [[768, 1024], [820, 1180], [1000, 1300]]) {
      await page.setViewportSize({ width, height });
      for (const path of ['/discover', '/explore', `/journey/${ids[0]}`, '/login']) {
        await page.goto(path);
        await expect(menu, `${path} at ${width}`).toBeVisible();
        await expect(page.locator('header[data-site-chrome]'), `${path} at ${width}`).toBeHidden();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} at ${width}`).toBe(true);
        const bar = (await menu.boundingBox())!;
        expect(bar.width).toBeLessThanOrEqual(560); expect(Math.abs(bar.x + bar.width / 2 - width / 2)).toBeLessThan(2);
      }
      await page.goto('/discover');
      const card = (await page.getByRole('list', { name: 'Recently shared journeys' }).getByRole('link', { name: /^Open journey: Goa slow weekend/ }).boundingBox())!;
      expect(Math.abs(card.x + card.width / 2 - width / 2)).toBeLessThan(3);
      const account = (await page.getByRole('link', { name: 'Login / Profile' }).boundingBox())!;
      expect(Math.abs(account.x + account.width - (width - 18))).toBeLessThan(2); // The search bar fills the row.
      await expect(page.getByTestId('phone-globe')).toHaveCount(1);
    }
    await page.setViewportSize({ width: 960, height: 600 });
    await expect(menu).toBeHidden(); await expect(page.locator('header[data-site-chrome]')).toBeVisible();
    await expect(page.getByTestId('phone-globe')).toHaveCount(0);
  } finally { for (const id of ids) await request.delete(`http://127.0.0.1:54329/rest/v1/journeys?id=eq.${id}`, { headers }); }
});

test('leaving Home while the globe is still flying does not crash the next page', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like Home is for phones only.');
  test.setTimeout(120000);
  const errors: string[] = [], globe = page.getByTestId('phone-globe'), ids = await seed(request);
  page.on('pageerror', error => errors.push(error.message));
  await page.route(/satellite-streets-v12/, route => route.fulfill({ json: { version: 8, sources: {}, layers: [], glyphs: 'mapbox://fonts/mapbox/{fontstack}/{range}.pbf' } }));
  try {
    for (const leave of ['the journey', 'Search']) {
      await page.goto('/discover');
      await expect(globe).toHaveAttribute('data-state', 'ready', { timeout: 30000 });
      const card = page.getByRole('list', { name: 'Recently shared journeys' }).locator('li:not([aria-hidden]) a', { hasText: 'Alleppey backwaters' }), side = page.getByRole('list', { name: 'Recently shared journeys' }).getByRole('link', { name: /^Open journey: Varkala cliff walk/ });
      const first = (await side.boundingBox())!;
      await page.touchscreen.tap(first.x + 20, first.y + first.height / 2);
      await expect(page.getByText('Tap a stop to open Varkala cliff walk')).toBeVisible();
      const box = (await card.boundingBox())!;
      await page.touchscreen.tap(box.x + 20, box.y + box.height / 2);
      await expect(page.getByText('Tap a stop to open Alleppey backwaters')).toBeVisible();
      await page.waitForTimeout(600); // The flight takes 2.4 seconds.
      if (leave === 'Search') await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Search', exact: true }).click();
      else await card.click();
      await expect(page).toHaveURL(leave === 'Search' ? /\/explore$/ : /\/journey\//);
      await expect(globe).toHaveCount(0);
      await page.waitForTimeout(300);
      await expect(page.getByText('This page couldn’t load')).toHaveCount(0);
      await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeVisible();
    }
    expect(errors).toEqual([]);
  } finally { for (const id of ids) await request.delete(`http://127.0.0.1:54329/rest/v1/journeys?id=eq.${id}`, { headers }); }
});
