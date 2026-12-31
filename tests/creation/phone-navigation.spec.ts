import { expect, test, type Page } from '@playwright/test';
import { initialNavigationScroll, nextNavigationScroll } from '../../src/lib/navigation-scroll';

const token = (() => { const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url'); return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: '10000000-0000-0000-0000-000000000001', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.test-signature`; })();
const headers = { Authorization: `Bearer ${token}` };
const rest = 'http://127.0.0.1:54329/rest/v1';

test('the bar shrinks after deliberate travel down and returns on the way up', () => {
  const walk = (offsets: number[]) => offsets.reduce((state, offset) => nextNavigationScroll(state, offset, 1000), initialNavigationScroll()).compact;
  expect(walk([10, 20])).toBe(false);
  expect(walk([20, 40])).toBe(true);
  expect(walk([200, 190])).toBe(true);
  expect(walk([200, 184])).toBe(false);
  expect(walk([200, 5])).toBe(false);
  expect(walk([1000, 1080, 1000])).toBe(true); // Bounce past the end is not travel.
});

test('phone bottom bar has the app\'s tabs and shrinks while scrolling', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'mobile', 'The bottom bar is for phones only.');
  test.setTimeout(120000);
  const ids: string[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://story-images.example/**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#4a607d"/></svg>' }));
  const nav = page.getByRole('navigation', { name: 'Mobile navigation' }), bar = nav.locator('> div');
  const settle = async (compact: boolean) => { await expect(nav).toHaveAttribute('data-compact', String(compact)); await page.waitForTimeout(260); };
  const scrollTo = (target: Page, y: number) => target.evaluate(value => window.scrollTo(0, value), y);
  try {
    for (let index = 0; index < 18; index++) {
      const id = crypto.randomUUID(); ids.push(id);
      expect((await request.post(`${rest}/rpc/save_journey`, { headers, data: { payload: { id, title: `Bar trip ${index}`, description: 'Tea hills.', destination_slug: 'munnar', traveler_type: 'friends', duration_days: 2, status: 'published', updated_at: null, cover_image_path: 'https://story-images.example/0.png',
        stops: [{ id: crypto.randomUUID(), sequence: 1, name: 'Tea Museum', latitude: 10.095, longitude: 77.06, day_number: 1 }] } } })).ok()).toBe(true);
    }
    for (const [width, height] of [[320, 568], [390, 664], [430, 932]]) {
      await page.setViewportSize({ width, height }); await page.goto('/explore');
      await expect(nav.getByRole('link')).toHaveText(['Explore', 'Search', 'Create', 'Notifications', 'Login']);
      await expect(nav.locator('[aria-current]')).toHaveText(['Search']);
      await page.waitForLoadState('networkidle'); await settle(false);
      const full = (await bar.boundingBox())!, slot = (await nav.boundingBox())!;
      await page.screenshot({ path: info.outputPath(`explore-full-${width}.png`) });
      await scrollTo(page, 60); await settle(true);
      const small = (await bar.boundingBox())!;
      expect(Math.round(small.width)).toBe(262); expect(small.height).toBeLessThan(full.height);
      expect(Math.abs(small.y + small.height - full.y - full.height)).toBeLessThan(1);
      expect(await nav.boundingBox()).toEqual(slot);
      for (const link of await nav.getByRole('link').all()) { const box = (await link.boundingBox())!; expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44); }
      await expect(nav.getByRole('link', { name: 'Explore', exact: true })).toHaveAttribute('href', '/discover');
      await page.screenshot({ path: info.outputPath(`explore-small-${width}.png`) });
      await scrollTo(page, 40); await settle(false);
      await scrollTo(page, 90); await settle(true);
      await scrollTo(page, 0); await settle(false);
    }

    // A new page starts with the full bar, and forms keep it.
    await scrollTo(page, 90); await settle(true);
    await nav.getByRole('link', { name: 'Login', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/); await settle(false);
    await page.setViewportSize({ width: 320, height: 480 }); await scrollTo(page, 90); await settle(false);

    // Home: the opened list starts small, like the app, and follows the list's own scrolling.
    await page.setViewportSize({ width: 390, height: 664 }); await page.goto('/discover');
    await settle(false);
    await page.getByRole('button', { name: 'Expand journeys' }).click(); await settle(true);
    const list = page.locator('[data-navigation-scroll]');
    await list.evaluate(element => { element.scrollTop = 120; }); await settle(true);
    await page.screenshot({ path: info.outputPath('home-small.png') });
    await list.evaluate(element => { element.scrollTop = 80; }); await settle(false);
    await list.evaluate(element => { element.scrollTop = 140; }); await settle(true);
    await page.getByRole('button', { name: 'Collapse journeys' }).click(); await settle(false);
    await page.screenshot({ path: info.outputPath('home-full.png') });
    expect(errors).toEqual([]);
  } finally { for (const id of ids) await request.delete(`${rest}/journeys?id=eq.${id}`, { headers }); }
});
