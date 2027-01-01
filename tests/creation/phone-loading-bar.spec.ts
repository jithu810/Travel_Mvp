import { expect, test, type Page } from '@playwright/test';

// The thin bar at the top while a page opens. Page data is held back here so the slow moment can be seen.
test.beforeEach(({}, info) => { test.skip(info.project.name !== 'mobile', 'Phone sizes only for now.'); });

const bar = (page: Page) => page.getByTestId('loading-bar');
const tab = (page: Page, name: string) => page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name, exact: true });
/** Holds page data until released; `prefetch` also holds the early loading screens. */
async function holdPages(page: Page, prefetch = false) {
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(url => url.searchParams.has('_rsc'), async route => {
    if (prefetch || !route.request().headers()['next-router-prefetch']) await gate;
    await route.continue().catch(() => { /* The page moved on. */ });
  });
  return release;
}
/** Every state the bar goes through from now on. */
async function record(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = []; Object.assign(window, { barStates: seen });
    const element = document.querySelector('[data-testid="loading-bar"]')!;
    new MutationObserver(() => seen.push(element.getAttribute('data-state')!)).observe(element, { attributes: true, attributeFilter: ['data-state'] });
  });
  return () => page.evaluate(() => (window as unknown as { barStates: string[] }).barStates);
}

test('runs until the real page replaces its loading screen', async ({ page }, info) => {
  await page.goto('/login'); await page.waitForLoadState('networkidle');
  await expect(bar(page)).toHaveAttribute('data-state', 'idle');
  await expect(bar(page)).toHaveCSS('opacity', '0');
  const release = await holdPages(page);
  await tab(page, 'Search').click();
  await expect(page).toHaveURL(/\/explore$/);
  await expect(page.getByRole('status', { name: 'Loading Explore' })).toBeVisible();
  await expect(bar(page)).toHaveAttribute('data-state', 'running');
  await expect(bar(page)).toHaveCSS('opacity', '1');
  await page.waitForTimeout(600);
  const box = (await bar(page).boundingBox())!, width = page.viewportSize()!.width;
  expect(box.y).toBe(0); expect(box.height).toBe(3);
  expect(box.width).toBeGreaterThan(width * 0.2); expect(box.width).toBeLessThan(width * 0.95);
  await page.screenshot({ path: info.outputPath('loading-bar.png') });
  release();
  await expect(page.getByRole('status', { name: 'Loading Explore' })).toHaveCount(0);
  await expect(bar(page)).toHaveAttribute('data-state', 'idle');
  await expect(bar(page)).toHaveCSS('opacity', '0');
});

test('runs while there is no loading screen yet, and ends after Back', async ({ page }) => {
  const release = await holdPages(page, true);
  await page.goto('/login');
  const states = await record(page);
  await tab(page, 'Search').click();
  await expect(bar(page)).toHaveAttribute('data-state', 'running');
  await expect(page).toHaveURL(/\/login$/);
  release();
  await expect(page).toHaveURL(/\/explore$/);
  await expect(bar(page)).toHaveAttribute('data-state', 'idle');
  await page.goBack();
  await expect(page).toHaveURL(/\/login$/);
  await expect(bar(page)).toHaveAttribute('data-state', 'idle');
  expect((await states()).at(-1)).toBe('idle');
});

test('stays hidden for the page you are already on', async ({ page }) => {
  await page.goto('/explore'); await page.waitForLoadState('networkidle');
  await expect(bar(page)).toHaveAttribute('data-state', 'idle');
  const states = await record(page);
  await tab(page, 'Search').click();
  await page.waitForTimeout(500);
  expect(await states()).toEqual([]);
});

test('gives up when a page never arrives', async ({ page }) => {
  await page.clock.install();
  const release = await holdPages(page, true);
  await page.goto('/login');
  await tab(page, 'Search').click();
  await expect(bar(page)).toHaveAttribute('data-state', 'running');
  await page.clock.runFor(14_000);
  await expect(bar(page)).toHaveAttribute('data-state', 'running');
  await page.clock.runFor(2_000);
  await expect(bar(page)).toHaveAttribute('data-state', 'idle');
  release();
});
