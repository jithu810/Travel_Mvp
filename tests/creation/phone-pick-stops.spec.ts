import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { mockNavigationMap } from '../fixtures/navigation-map';

// "Pick stops for this trip": Remix > cards > preview > Travel Mode with only those stops. Synthetic data only.
const owner = '10000000-0000-0000-0000-000000000001', fixture = 'http://127.0.0.1:54329';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const expires_at = Math.floor(Date.now() / 1000) + 3600;
const access_token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: owner, role: 'authenticated', exp: expires_at })}.test-signature`;
const headers = { Authorization: `Bearer ${access_token}` };
const names = ['Tea Museum', 'Echo Point', 'Top Station', 'Spice Garden', 'Lake View'];
const seeded: string[] = [];

async function seed(request: APIRequestContext) {
  const id = crypto.randomUUID(), stopIds = names.map(() => crypto.randomUUID());
  const response = await request.post(`${fixture}/rest/v1/rpc/save_journey`, { headers, data: { payload: { id, title: 'Synthetic hills trip', description: 'Two slow days.', destination_slug: 'munnar', traveler_type: 'friends', duration_days: 2, status: 'published', updated_at: null, cover_image_path: '/images/munnar.jpg',
    stops: names.map((name, index) => ({ id: stopIds[index], sequence: index + 1, name, description: `Notes for ${name}.`, latitude: 10.09 + index * 0.02, longitude: 77.06 + index * 0.02, photo_path: null, rating: null, day_number: index < 3 ? 1 : 2 })) } } });
  expect(response.ok()).toBe(true);
  seeded.push(id);
  return { id, stopIds };
}
const card = (page: Page) => page.getByTestId('pick-stop-card');
async function openPicker(page: Page) {
  await page.getByRole('button', { name: 'Remix', exact: true }).click();
  await page.getByRole('dialog', { name: 'Make this journey yours' }).getByRole('button', { name: /^Pick stops for this trip/ }).click();
  await expect(page.getByRole('dialog', { name: 'Pick stops' })).toBeVisible();
}
async function swipe(page: Page, distance: number) {
  const box = (await card(page).boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y + distance / 2, { steps: 4 }); await page.mouse.move(x, y + distance, { steps: 4 }); await page.mouse.up();
}
const choose = async (page: Page, choice: 'Select' | 'Discard', name: string) => { await page.getByRole('button', { name: `${choice} ${name}`, exact: true }).click(); await expect(card(page).getByRole('heading', { name })).toHaveCount(0); };
const travelStops = (page: Page) => page.getByTestId('travel-stop').evaluateAll(items => items.map(item => item.querySelector('.font-semibold')?.textContent));

test.beforeEach(async ({ page, context }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like journey page is for phones only.');
  test.setTimeout(120000);
  await context.route(/^https?:\/\/(?!(localhost|127\.0\.0\.1)[:/])/, route => route.abort());
  await mockNavigationMap(page);
});
test.afterEach(async ({ request }) => { for (const id of seeded.splice(0)) await request.delete(`${fixture}/rest/v1/journeys?id=eq.${id}`, { headers }); });

test('picked stops are previewed and travelled, and nothing is saved', async ({ page, request }, info) => {
  const { id, stopIds } = await seed(request), errors: string[] = [], writes: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', call => { if (call.method() !== 'GET' && call.url().includes('/api/')) writes.push(call.url()); });
  await page.goto(`/journey/${id}`);
  await openPicker(page);
  for (const [width, height] of [[320, 568], [390, 664], [430, 932]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const name of ['Discard Tea Museum', 'Undo', 'Select Tea Museum']) {
      const button = page.getByRole('button', { name, exact: true });
      await expect(button, `${name} at ${width}`).toBeInViewport({ ratio: 1 });
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({ path: info.outputPath(`pick-${width}.png`) });
  }
  await page.setViewportSize({ width: 390, height: 664 });
  const dialog = page.getByRole('dialog', { name: 'Pick stops' });
  await expect(dialog.getByRole('button', { name: 'Undo' })).toBeDisabled();
  await swipe(page, -30); // Too short to count.
  await expect(dialog).toContainText('Stop 1 of 5');
  await choose(page, 'Select', 'Tea Museum');
  await swipe(page, 140);
  await expect(dialog).toContainText('Stop 3 of 5'); await expect(dialog).toContainText('1 selected · 1 discarded');
  await dialog.getByRole('button', { name: 'Undo' }).click();
  await expect(card(page).getByRole('heading', { name: 'Echo Point' })).toBeVisible();
  await choose(page, 'Discard', 'Echo Point');
  await swipe(page, -140);
  await expect(dialog).toContainText('Stop 4 of 5'); await expect(dialog).toContainText('2 selected · 1 discarded');
  await choose(page, 'Discard', 'Spice Garden');
  await choose(page, 'Select', 'Lake View');
  const done = dialog.getByRole('button', { name: 'See my trip' });
  await expect(done).toBeFocused();
  await page.screenshot({ path: info.outputPath('pick-done.png') });
  await done.click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Your trip · 3 of 5 stops')).toBeVisible();
  await expect(page.getByText('Stop 1 of 3 · Day 1')).toBeVisible();
  const start = page.getByRole('link', { name: 'Start with 3 stops →' });
  await expect(start).toBeInViewport({ ratio: 1 });
  await expect(start).toHaveAttribute('href', `/travel/${id}?stops=${[0, 2, 4].map(index => stopIds[index]).join(',')}`);
  await page.screenshot({ path: info.outputPath('preview.png') });
  await page.getByRole('button', { name: 'Next stop' }).click();
  await page.getByRole('button', { name: 'Remove Top Station from this trip' }).click();
  await expect(page.getByText('Stop 2 of 2 · Day 2')).toBeVisible();
  await page.getByRole('link', { name: 'Start with 2 stops →' }).click();

  await expect(page.getByTestId('picked-stops')).toHaveText('Your trip · 2 of 5 stops');
  expect(await travelStops(page)).toEqual(['Tea Museum', 'Lake View']);
  await page.getByRole('button', { name: 'Start Journey', exact: true }).click();
  await page.screenshot({ path: info.outputPath('travel.png') });
  await page.getByRole('button', { name: 'Mark Stop Complete' }).click();
  await page.reload();
  await expect(page.getByTestId('travel-progress')).toHaveText('1 / 2 stops · 50%');
  await page.getByRole('button', { name: 'Mark Stop Complete' }).click();
  await expect(page.getByTestId('travel-mode')).toHaveAttribute('data-state', 'COMPLETED');
  expect(writes).toEqual([]); expect(errors).toEqual([]);
});

test('no stops is refused, Back returns to the whole journey, and a copy still asks for a login', async ({ page, request }) => {
  const { id } = await seed(request);
  await page.goto(`/journey/${id}`);
  await openPicker(page);
  for (const name of names) await choose(page, 'Discard', name);
  await expect(page.getByText('No stops selected')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeFocused();
  await expect(page.getByRole('button', { name: 'See my trip' })).toBeDisabled();
  await page.getByRole('button', { name: 'Undo' }).click();
  await choose(page, 'Select', 'Lake View');
  await page.getByRole('button', { name: 'See my trip' }).click();
  await expect(page.getByRole('link', { name: 'Start with 1 stop →' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Remove/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to the whole journey' }).click();
  await expect(page.getByText('Stop 1 of 5 · Day 1')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start Journey →' })).toHaveAttribute('href', `/travel/${id}`);
  await page.getByRole('button', { name: 'Remix', exact: true }).click();
  await page.getByRole('button', { name: /^Save an editable copy/ }).click();
  await expect(page.getByRole('dialog', { name: 'Log in to continue' })).toContainText('Sign in to remix');
});

test('a trip under way is never replaced by another choice of stops', async ({ page, request }) => {
  const { id, stopIds } = await seed(request), key = `journeycreator:travel:v1:${id}`;
  const stored = () => page.evaluate(name => sessionStorage.getItem(name), key);
  const picked = `/travel/${id}?stops=${stopIds[3]},${stopIds[1]}`;
  await page.goto(`/travel/${id}`);
  await page.getByRole('button', { name: 'Start Journey', exact: true }).click();
  await page.getByRole('button', { name: 'Mark Stop Complete' }).click();
  const before = await stored();
  await page.goto(picked);
  await expect(page.getByRole('heading', { name: 'You already have a trip under way' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start Journey', exact: true })).toHaveCount(0);
  expect(await stored()).toBe(before);
  await page.getByRole('link', { name: 'Continue that trip' }).click();
  await expect(page).toHaveURL(`/travel/${id}`);
  await expect(page.getByTestId('travel-progress')).toHaveText('1 / 5 stops · 20%');
  await page.getByRole('button', { name: 'End Journey', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm End' }).click();

  await page.goto(picked); // Any order in the link: the creator's order is kept.
  expect(await travelStops(page)).toEqual(['Echo Point', 'Spice Garden']);
  await expect(page.getByText('outdated or invalid', { exact: false })).toHaveCount(0);
  await page.getByRole('button', { name: 'Start Journey', exact: true }).click();
  await page.goto(`/travel/${id}`); // And the other way round.
  await expect(page.getByTestId('travel-under-way')).toContainText('2 of the 5 stops');
  await page.getByRole('link', { name: 'Continue that trip' }).click();
  await expect(page.getByTestId('travel-mode')).toHaveAttribute('data-state', 'ACTIVE');
  await expect(page.getByTestId('travel-progress')).toHaveText('0 / 2 stops · 0%');
});

test('links with stops the journey no longer has are explained', async ({ page, request }) => {
  const { id, stopIds } = await seed(request);
  await page.goto(`/travel/${id}?stops=${stopIds[0]},${crypto.randomUUID()}`);
  await expect(page.getByTestId('picked-stops')).toHaveText('Your trip · 1 of 5 stops. One stop you picked is no longer in this journey.');
  for (const query of [`stops=${crypto.randomUUID()}`, 'stops=', 'stops=%3Cscript%3E']) {
    await page.goto(`/travel/${id}?${query}`);
    await expect(page.getByRole('heading', { name: 'Your stops aren’t in this journey' })).toBeVisible();
    await expect(page.getByTestId('travel-mode')).toHaveCount(0);
  }
});

test('the last route is saved before a new choice of stops can start', async ({ page, context, request }, info) => {
  const { id, stopIds } = await seed(request);
  const track = page.getByTestId('travel-track'), begin = page.getByRole('button', { name: 'Start Journey', exact: true });
  const user = { id: owner, aud: 'authenticated', role: 'authenticated', email: 'synthetic@example.com', app_metadata: { provider: 'email' }, user_metadata: {} };
  await context.addCookies([{ name: 'sb-127-auth-token', value: `base64-${encode({ access_token, refresh_token: 'test-refresh', expires_at, expires_in: 3600, token_type: 'bearer', user })}`, domain: 'localhost', path: '/' }]);
  const offline = (url: URL) => url.pathname.endsWith('/track');
  await page.goto(`/travel/${id}`);
  await expect(page.getByRole('button', { name: 'Start Journey', exact: true })).toBeEnabled();
  await page.route(offline, route => route.request().method() === 'POST' ? route.abort() : route.continue());
  await page.getByRole('button', { name: 'Start Journey', exact: true }).click();
  await page.getByRole('button', { name: 'End Journey', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm End' }).click();
  await expect(page.getByTestId('travel-track')).toHaveAttribute('data-sync', 'pending');
  await page.goto(`/travel/${id}?stops=${stopIds[0]}`);
  await expect(page.getByRole('button', { name: 'Saving your last route…' })).toBeDisabled();
  await page.unroute(offline);
  await page.reload(); // Opening the page saves it without a tap.
  await expect(page.getByTestId('travel-track')).toHaveAttribute('data-sync', 'saved');
  await page.getByRole('button', { name: 'Start Journey', exact: true }).click();
  await expect(page.getByTestId('travel-mode')).toHaveAttribute('data-state', 'ACTIVE');

  // A refused save never clears by itself: the traveler decides, and keeps the route until then.
  await page.route(offline, route => route.request().method() === 'POST' ? route.fulfill({ status: 401, json: { error: 'Login required.' } }) : route.continue());
  await page.getByRole('button', { name: 'End Journey', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm End' }).click();
  await expect(track).toHaveAttribute('data-sync', 'conflict');
  await page.goto(`/travel/${id}?stops=${stopIds[1]}`);
  await expect(page.getByText('The route of your last trip couldn’t be saved.', { exact: false })).toBeVisible();
  await expect(begin).toBeDisabled();
  await page.screenshot({ path: info.outputPath('route-not-saved.png') });
  await page.getByRole('button', { name: 'Start without it' }).click();
  await page.getByRole('button', { name: 'Keep waiting' }).click();
  await expect(begin).toBeDisabled();
  await page.getByRole('button', { name: 'Start without it' }).click();
  await page.getByRole('button', { name: 'Leave it behind' }).click();
  await begin.click();
  await expect(page.getByTestId('travel-mode')).toHaveAttribute('data-state', 'ACTIVE');
});

test('a trip whose stops the creator changed can be ended, never silently dropped', async ({ page, request }, info) => {
  const { id, stopIds } = await seed(request), key = `journeycreator:travel:v1:${id}`;
  const stored = () => page.evaluate(name => sessionStorage.getItem(name), key);
  // As left by an earlier version of the journey: another order, and a stop that is gone.
  for (const old of [[stopIds[1], stopIds[0], stopIds[2]], [stopIds[0], crypto.randomUUID()]]) {
    await page.goto('/login');
    await page.evaluate(([name, value]) => sessionStorage.setItem(name, value), [key, JSON.stringify({ version: 1, journeyId: id, stopIds: old, completedIds: [old[0]], status: 'PAUSED', updatedAt: Date.now() - 1000 })]);
    const before = await stored();
    await page.goto(`/travel/${id}`);
    await expect(page.getByTestId('travel-under-way')).toContainText('have changed since you started');
    await expect(page.getByRole('link', { name: 'Continue that trip' })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('under-way.png') });
    await page.getByRole('button', { name: 'End that trip' }).click();
    await page.getByRole('button', { name: 'Keep that trip' }).click();
    expect(await stored()).toBe(before);
    await page.getByRole('button', { name: 'End that trip' }).click();
    await page.getByRole('button', { name: 'Confirm End' }).click();
    await expect(page.getByTestId('travel-progress')).toHaveText('0 / 5 stops · 0%');
    await page.getByRole('button', { name: 'Start Journey', exact: true }).click();
    await expect(page.getByTestId('travel-mode')).toHaveAttribute('data-state', 'ACTIVE');
  }
});

test('removing a stop while a card is flying off leaves the cards working', async ({ page, request }) => {
  const { id } = await seed(request);
  await page.goto(`/journey/${id}`);
  await openPicker(page);
  for (const [index, name] of names.entries()) await choose(page, index < 3 ? 'Select' : 'Discard', name);
  await page.getByRole('button', { name: 'See my trip' }).click();
  await expect(page.getByRole('link', { name: 'Start with 3 stops →' })).toBeFocused();
  await page.getByRole('button', { name: 'Next stop' }).click();
  await expect(page.getByText('Stop 2 of 3 · Day 1')).toBeVisible();
  await page.evaluate(() => { // Both taps within the card's 210 ms flight.
    document.querySelector<HTMLButtonElement>('[aria-label="Next stop"]')!.click();
    document.querySelector<HTMLButtonElement>('[aria-label="Remove Echo Point from this trip"]')!.click();
  });
  await expect(page.getByText('Stop 2 of 2 · Day 1')).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByTestId('phone-stop-card').getByText('Top Station', { exact: true })).toBeInViewport();
  await page.getByRole('button', { name: 'Previous stop' }).click();
  await expect(page.getByText('Stop 1 of 2 · Day 1')).toBeVisible();
  await page.getByRole('button', { name: 'Pick again' }).click();
  await expect(page.getByRole('dialog', { name: 'Pick stops' })).toContainText('Stop 1 of 5');
});

test('one map for the whole visit, showing only the picked stops', async ({ page, request }) => {
  const { id } = await seed(request), styles: string[] = [];
  await page.route('**/styles/v1/mapbox/satellite-streets-v12?*', route => { styles.push(route.request().url()); return route.fulfill({ json: { version: 8, sources: {}, layers: [] } }); });
  await page.goto(`/journey/${id}`);
  await expect(page.getByTestId('phone-journey-map')).toHaveAttribute('data-state', 'ready', { timeout: 30000 });
  const pins = page.getByTestId('phone-stop-pin');
  await expect(pins).toHaveCount(5);
  await openPicker(page);
  for (const [index, name] of names.entries()) await choose(page, index === 1 || index === 4 ? 'Select' : 'Discard', name);
  await page.getByRole('button', { name: 'See my trip' }).click();
  await expect(pins).toHaveCount(2);
  for (const pin of await pins.all()) await expect(pin).toBeInViewport();
  await expect(page.getByTestId('journey-buddy')).toHaveCount(1);
  await page.getByRole('button', { name: 'Back to the whole journey' }).click();
  await expect(pins).toHaveCount(5);
  expect(styles).toHaveLength(1);
});
