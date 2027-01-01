import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { stopRoute, type Point } from '../../src/lib/discovery/globe-walk';

const owner = '10000000-0000-0000-0000-000000000001';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: owner, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.test-signature`;
const headers = { Authorization: `Bearer ${token}` };
const names = ['Tea Museum', 'Mattupetty Dam', 'Top Station'];
async function seed(request: APIRequestContext, title: string, empty = false) {
  const id = crypto.randomUUID();
  const response = await request.post('http://127.0.0.1:54329/rest/v1/rpc/save_journey', { headers, data: { payload: { id, title, description: 'Two slow days in the tea hills.', destination_slug: 'munnar', traveler_type: 'friends', duration_days: 2, status: 'published', updated_at: null, cover_image_path: '/images/munnar.jpg',
    stops: empty ? [] : [[10.095, 77.06], [10.106, 77.124], [10.123, 77.245]].map(([latitude, longitude], index) => ({ id: crypto.randomUUID(), sequence: index + 1, name: names[index], description: index === 2 ? '' : `Notes about ${names[index]}.`, latitude, longitude, photo_path: index === 0 ? 'https://story-images.example/tea.png' : null, rating: index === 0 ? 4 : null, day_number: 1 })) } } });
  expect(response.ok()).toBe(true);
  return id;
}
async function swipe(page: Page, distance: number) {
  const box = (await page.getByTestId('phone-stop-card').boundingBox())!, x = box.x + box.width / 2, y = box.y + 60;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + distance, y, { steps: 6 }); await page.mouse.up();
}

test('phone journey works like the app: map, swipeable stop cards, story and about', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like journey page is for phones only.');
  test.setTimeout(150000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://story-images.example/**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#4a7d52"/></svg>' }));
  const id = await seed(request, 'Munnar tea hills with friends and a long title');
  try {
    await page.goto(`/journey/${id}`);
    const card = page.getByTestId('phone-stop-card'), nav = page.getByRole('navigation', { name: 'Mobile navigation' });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Munnar tea hills with friends and a long title');
    await expect(page.locator('header[data-site-chrome]')).toBeHidden();
    await expect(page.getByTestId('journey-map')).toHaveCount(0); // The website's own map must not load as well.
    await expect.poll(() => page.getByTestId('phone-journey-map').getAttribute('data-state'), { timeout: 25000 }).toMatch(/ready|unconfigured|error/);
    await expect(page.getByText('Stop 1 of 3 · Day 1')).toBeVisible();
    await expect(card).toContainText('Tea Museum');
    await page.waitForTimeout(1500);
    await page.screenshot({ path: info.outputPath('journey.png') });

    await swipe(page, -120);
    await expect(page.getByText('Stop 2 of 3 · Day 1')).toBeVisible();
    await expect(card).toContainText('Mattupetty Dam');
    await expect(page.getByRole('dialog')).toHaveCount(0); // A swipe never opens the story.
    await swipe(page, 120);
    await expect(card).toContainText('Tea Museum');
    await swipe(page, -30); // Too short: the card springs back.
    await expect(card).toContainText('Tea Museum');
    await expect.poll(() => card.evaluate(element => element.style.transform)).toBe('');
    await page.getByRole('button', { name: 'Next stop' }).click(); await expect(card).toContainText('Mattupetty Dam');
    await page.getByRole('button', { name: 'Next stop' }).click(); await expect(card).toContainText('Top Station');
    await page.waitForTimeout(700);
    await page.screenshot({ path: info.outputPath('last-stop.png') });
    await page.getByRole('button', { name: 'Return to first stop' }).click(); await expect(card).toContainText('Tea Museum');

    if (await page.getByTestId('phone-journey-map').getAttribute('data-state') === 'ready') {
      await page.getByRole('button', { name: 'Show the whole journey on the map' }).click();
      await page.waitForTimeout(700);
      const map = (await page.getByRole('region', { name: 'Journey map' }).boundingBox())!;
      for (const pin of await page.getByTestId('phone-stop-pin').all()) { const box = (await pin.boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(map.width); expect(box.y).toBeGreaterThanOrEqual(48); expect(box.y + box.height).toBeLessThanOrEqual(map.y + map.height); }
      await page.getByRole('button', { name: 'Stop 3: Top Station', exact: true }).click();
      await expect(card).toContainText('Top Station');
      await page.getByRole('button', { name: 'Return to first stop' }).click(); await expect(card).toContainText('Tea Museum');
    }

    await page.getByRole('button', { name: 'Read stop 1: Tea Museum' }).click();
    const story = page.getByRole('dialog', { name: 'Stop 1 of 3' });
    await expect(story).toContainText('Notes about Tea Museum.'); await expect(story.getByRole('img', { name: 'Tea Museum photo' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('story.png') });
    await page.getByRole('button', { name: 'Next →' }).click();
    await expect(page.getByRole('dialog', { name: 'Stop 2 of 3' })).toContainText('Mattupetty Dam');
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(card).toContainText('Mattupetty Dam');
    await page.getByRole('button', { name: 'About this journey' }).click();
    await expect(page.getByRole('dialog', { name: 'About this journey' })).toContainText('Two slow days in the tea hills.');
    await page.screenshot({ path: info.outputPath('about.png') });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Save journey' }).click();
    await expect(page.getByRole('dialog', { name: 'Log in to continue' })).toBeVisible();
    await page.getByRole('button', { name: 'Close login' }).click();
    await expect(page.getByRole('link', { name: 'Start Journey' })).toHaveAttribute('href', `/travel/${id}`);

    for (const [width, height] of [[320, 568], [375, 553], [360, 640], [390, 664], [430, 932]]) {
      await page.setViewportSize({ width, height }); await page.goto(`/journey/${id}`);
      await expect(page.getByRole('button', { name: 'Save journey' })).toBeVisible();
      const start = (await page.getByRole('link', { name: 'Start Journey' }).boundingBox())!, bar = (await nav.boundingBox())!;
      expect(start.y + start.height).toBeLessThan(bar.y);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: info.outputPath(`journey-${width}x${height}.png`) });
      await card.evaluate(element => element.scrollIntoView({ block: 'end' }));
      const box = (await card.boundingBox())!, photo = (await page.getByRole('button', { name: 'View stop 1: Tea Museum' }).boundingBox())!, rail = (await page.getByRole('group', { name: 'Social actions' }).boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(start.y);
      expect(rail.height).toBeLessThanOrEqual(photo.height + 1);
      expect(await page.getByRole('group', { name: 'Social actions' }).evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true);
    }
    // Wider screens keep the website layout.
    await page.setViewportSize({ width: 1024, height: 1180 });
    await expect(page.getByTestId('journey-stop')).toHaveCount(3); await expect(page.getByTestId('journey-stop').first()).toBeVisible();
    await expect(card).toBeHidden(); await expect(page.getByTestId('journey-map')).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally { await request.delete(`http://127.0.0.1:54329/rest/v1/journeys?id=eq.${id}`, { headers }); }
});

test('Buddy passes every stop on his way, and returns straight to the first after the last', () => {
  const places: (Point | null)[] = [[77, 10], [77.1, 10], [77.2, 10], [77.3, 10]];
  const way = (reached: number, target: number, direction = 0, at: Point | null = places[reached], on = places) => stopRoute(on, { at, reached, direction }, target)?.map(step => step.index);
  expect(way(0, 1)).toEqual([1]); expect(way(0, 3)).toEqual([1, 2, 3]); expect(way(2, 0)).toEqual([1, 0]);
  expect(way(3, 0)).toEqual([0]); expect(way(1, 1)).toEqual([]);
  // Halfway from stop 1 to stop 2: on to stop 3, or back to stop 1 first.
  expect(way(0, 2, 1, [77.05, 10])).toEqual([1, 2]); expect(way(0, 0, 1, [77.05, 10])).toEqual([0]);
  expect(way(1, 0, 1, [77.15, 10])).toEqual([1, 0]);
  expect(stopRoute(places, { at: [77.05, 10], reached: 0, direction: 1 }, 1)![0].leg.path[0]).toEqual([77.05, 10]);
  // No way to walk: nowhere yet, or a stop on the way without a place on the map.
  expect(way(-1, 1, 0, null)).toBeUndefined(); expect(way(0, 2, 0, places[0], [places[0], null, places[2]])).toBeUndefined();
  expect(way(0, 1, 0, places[0], [places[0], places[0], places[2]])).toEqual([]); // Two stops at one place.
});

test('on the journey map Buddy walks to the chosen stop while its photo grows', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like journey page is for phones only.');
  test.setTimeout(90000);
  await page.route('https://story-images.example/**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#d9822b"/></svg>' }));
  const id = await seed(request, 'Munnar with Buddy');
  try {
    await page.goto(`/journey/${id}`);
    const map = page.getByTestId('phone-journey-map'), buddy = page.getByTestId('journey-buddy'), photo = page.getByTestId('growing-photo'), card = page.getByTestId('phone-stop-card');
    await expect.poll(() => map.getAttribute('data-state'), { timeout: 25000 }).toMatch(/ready|unconfigured|error/);
    test.skip(await map.getAttribute('data-state') !== 'ready', 'Needs the real map.');
    await expect(buddy).toHaveAttribute('data-pose', 'resting');
    await page.waitForTimeout(800); await page.screenshot({ path: info.outputPath('buddy-resting.png') });
    await page.getByRole('button', { name: 'Next stop' }).click();
    await expect(buddy).toHaveAttribute('data-pose', 'walking'); await expect(photo).toHaveCount(0); // Stop 2 has no photo.
    await expect(buddy).toHaveAttribute('data-pose', 'resting', { timeout: 6000 });
    await page.getByRole('button', { name: 'Previous stop' }).click();
    await expect(photo).toBeVisible();
    await page.waitForTimeout(800); await page.screenshot({ path: info.outputPath('buddy-walking.png') });
    await expect(photo).toHaveCount(0, { timeout: 6000 }); await expect(buddy).toHaveAttribute('data-pose', 'resting');
    await expect(card).toContainText('Tea Museum');
    await page.waitForTimeout(300); await page.screenshot({ path: info.outputPath('buddy-arrived.png') });

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: 'Next stop' }).click(); await expect(card).toContainText('Mattupetty Dam');
    await page.getByRole('button', { name: 'Previous stop' }).click(); await expect(card).toContainText('Tea Museum');
    await expect(buddy).toHaveAttribute('data-pose', 'resting'); await expect(photo).toHaveCount(0);
    expect(await buddy.locator('div').evaluate(element => getComputedStyle(element).animationName)).toBe('none');
  } finally { await request.delete(`http://127.0.0.1:54329/rest/v1/journeys?id=eq.${id}`, { headers }); }
});
