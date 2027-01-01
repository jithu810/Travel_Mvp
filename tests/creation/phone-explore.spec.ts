import { expect, test, type APIRequestContext } from '@playwright/test';

const owner = '10000000-0000-0000-0000-000000000001';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: owner, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.test-signature`;
const headers = { Authorization: `Bearer ${token}` };
const colors = ['#4a7d52', '#7d5a4a', '#4a607d', '#7d734a'];
async function seed(request: APIRequestContext, title: string, index: number) {
  const id = crypto.randomUUID();
  const response = await request.post('http://127.0.0.1:54329/rest/v1/rpc/save_journey', { headers, data: { payload: { id, title, description: 'Tea hills.', destination_slug: 'munnar', traveler_type: index ? 'friends' : 'solo', duration_days: 2, status: 'published', updated_at: null, cover_image_path: `https://story-images.example/${index % 4}.png`,
    stops: [{ id: crypto.randomUUID(), sequence: 1, name: 'Tea Museum', latitude: 10.095, longitude: 77.06, day_number: 1 }] } } });
  expect(response.ok()).toBe(true);
  return id;
}

test('phone Explore works like the app: pinned search, two-column tiles, filters and more journeys', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like Explore page is for phones only.');
  test.setTimeout(150000);
  const errors: string[] = [], ids: string[] = [], prefix = `Hills ${Date.now()}`;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/search/geocode/v6/forward?**', route => route.fulfill({ json: { features: [{ id: 'phone-goa', geometry: { coordinates: [73.83, 15.49] }, properties: { name: 'Goa', full_address: 'Goa, India', feature_type: 'region', bbox: [73, 14, 75, 16] } }] } }));
  await page.route('https://story-images.example/**', route => route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="${colors[Number(/(\d)\.png/.exec(route.request().url())?.[1] || 0)]}"/></svg>` }));
  try {
    for (let index = 0; index < 26; index++) ids.push(await seed(request, `${prefix} ${index} tea hills with friends and a long title`, index));
    const tiles = page.getByTestId('phone-journey-tile'), input = page.getByRole('combobox', { name: 'Search journeys, places or travelers' }), filters = page.locator('[data-phone-screen] summary');
    await page.goto(`/explore?q=${encodeURIComponent(prefix)}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Explore journeys');
    await expect(page.locator('header[data-site-chrome]')).toBeHidden();
    await expect(page.getByText('26 journeys found')).toBeVisible();
    await expect(tiles).toHaveCount(24);
    await expect(page.locator('.mapboxgl-map')).toHaveCount(0); // The website's globe must not load on phones.
    await expect(page.getByRole('link', { name: 'Saved journeys' })).toHaveAttribute('href', '/saved');

    // The search bar stays on top while the tiles scroll, and Back returns to the same place.
    await page.mouse.move(180, 400); await page.mouse.wheel(0, 1200);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(800);
    expect((await input.boundingBox())!.y).toBeGreaterThanOrEqual(0); expect((await input.boundingBox())!.y).toBeLessThan(60);
    const place = await page.evaluate(() => scrollY);
    await tiles.nth(16).click(); await expect(page).toHaveURL(/\/journey\//);
    await page.goBack(); await expect(tiles).toHaveCount(24);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(place - 200);

    await page.getByRole('link', { name: 'More journeys →' }).click();
    await expect(tiles).toHaveCount(2);
    await page.getByRole('link', { name: 'Previous journeys' }).click(); await expect(tiles).toHaveCount(24);

    await filters.click();
    await page.screenshot({ path: info.outputPath('filters.png') });
    await page.getByRole('navigation', { name: 'Traveler type filters' }).getByRole('link', { name: 'Solo', exact: true }).click();
    await expect(tiles).toHaveCount(1); await expect(tiles).toHaveAttribute('data-traveler', 'solo');
    await expect(filters).toContainText('in use');
    await page.getByRole('navigation', { name: 'Traveler type filters' }).getByRole('link', { name: 'All', exact: true }).click();
    await expect(tiles).toHaveCount(24);
    await page.getByRole('navigation', { name: 'Journey collections' }).getByRole('link', { name: 'Popular', exact: true }).click();
    await expect(page).toHaveURL(/sort=popular/);

    await input.fill(`${prefix} 7`);
    await expect(page.getByRole('option', { name: 'Goa, India' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('suggestions.png') });
    await input.press('Enter');
    await expect(page.getByText('1 journey found')).toBeVisible(); await expect(tiles).toHaveCount(1);
    await input.fill('Nowhere to be found'); await input.press('Enter');
    await expect(page.getByRole('heading', { name: 'No journeys found.' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('empty.png') });
    await page.getByRole('link', { name: 'Clear search' }).click();
    await expect(page).toHaveURL(url => !url.searchParams.has('q') && url.searchParams.get('sort') === 'popular');
    await input.fill('Goa'); await page.getByRole('option', { name: 'Goa, India' }).click();
    await expect(page.locator('[data-phone-screen]').getByText('Journeys in Goa')).toBeVisible();
    await page.getByRole('link', { name: 'Clear destination' }).click();
    await expect(page).toHaveURL(url => !url.searchParams.has('destination'));

    for (const [width, height] of [[320, 568], [360, 640], [390, 664], [430, 932], [700, 900]]) {
      await page.setViewportSize({ width, height }); await page.goto(`/explore?q=${encodeURIComponent(prefix)}`);
      await expect(tiles.nth(1)).toBeVisible(); // The loading screen is swapped out first.
      const first = (await tiles.nth(0).boundingBox())!, second = (await tiles.nth(1).boundingBox())!, bar = (await input.boundingBox())!;
      expect(first.x).toBe(0); expect(second.y).toBe(first.y); expect(Math.abs(second.x + second.width - width)).toBeLessThanOrEqual(1);
      expect(bar.width).toBeGreaterThan(120);
      expect((await filters.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.waitForTimeout(400);
      await page.screenshot({ path: info.outputPath(`explore-${width}x${height}.png`) });
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      const more = (await page.getByRole('link', { name: 'More journeys →' }).boundingBox())!, nav = (await page.getByRole('navigation', { name: 'Mobile navigation' }).boundingBox())!;
      expect(more.y + more.height).toBeLessThanOrEqual(nav.y);
    }
    // Wider screens keep the website layout.
    await page.setViewportSize({ width: 1024, height: 1180 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('A world of journeys.');
    await expect(tiles.first()).toBeHidden(); await expect(page.getByTestId('journey-card').first()).toBeVisible();
    expect(errors).toEqual([]);
  } finally { for (const id of ids) await request.delete(`http://127.0.0.1:54329/rest/v1/journeys?id=eq.${id}`, { headers }); }
});
