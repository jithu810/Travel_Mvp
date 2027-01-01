import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

// The phone screen: app notifications, day headings and reading without a button. Shared behaviour is in notifications.spec.ts.
const owner = '10000000-0000-0000-0000-000000000001', other = '10000000-0000-0000-0000-000000000002';
const fixture = 'http://127.0.0.1:54329/__test/connections';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const journey = '/journey/30000000-0000-0000-0000-000000000001';

type News = { title: string; body?: string; kind?: 'welcome' | 'announcement'; link?: string | null; readAt?: string | null; createdAt?: string };
const news = ({ title, body = 'Something new.', kind = 'announcement', link = null, readAt = null, createdAt = new Date().toISOString() }: News) => ({ id: crypto.randomUUID(), recipient: owner, kind, title, body, link, readAt, createdAt });
/** Noon, some days ago, on the device's calendar. */
const daysAgo = (days: number) => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12).toISOString(); };
const seed = async (request: APIRequestContext, notifications: object[], requests: object[] = []) => { expect((await request.post(fixture, { data: { requests, notifications } })).ok()).toBe(true); };
const unread = async (request: APIRequestContext) => ((await (await request.get(fixture)).json()) as { notifications: { title?: string; readAt: string | null }[] }).notifications.filter(n => n.readAt === null).map(n => n.title);

const inbox = (page: Page) => page.getByRole('region', { name: 'Your notifications' });
const row = (page: Page, title: string) => inbox(page).getByRole('listitem').filter({ has: page.getByText(title, { exact: true }) });
const tab = (page: Page, count: number) => page.getByRole('link', { name: count ? `Notifications, ${count} unread` : 'Notifications', exact: true });
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test.beforeEach(async ({ request, context }, info) => {
  test.skip(info.project.name !== 'mobile', 'The phone screen only.');
  await request.delete(fixture);
  const user = { id: owner, aud: 'authenticated', role: 'authenticated', email: 'synthetic@example.com', app_metadata: { provider: 'email' }, user_metadata: { display_name: 'Test Creator' } };
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  const access_token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: owner, role: 'authenticated', exp: expires_at })}.test-signature`;
  await context.addCookies([{ name: 'sb-127-auth-token', value: `base64-${encode({ access_token, refresh_token: 'test-refresh', expires_at, expires_in: 3600, token_type: 'bearer', user })}`, domain: 'localhost', path: '/' }]);
});
test.afterEach(async ({ request }) => { await request.delete(fixture); });

test('welcome, announcements and buddy rows share one list under day headings', async ({ page, request }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const requestId = crypto.randomUUID();
  await seed(request, [
    news({ title: 'It is weekend time!', body: 'Need an idea?\nTake a look at this Goa journey.', link: journey }),
    { id: crypto.randomUUID(), recipient: owner, actor: other, requestId, kind: 'friend_request', readAt: null, createdAt: new Date(Date.now() - 1000).toISOString() },
    news({ title: 'Plan your next trip', link: '/create', readAt: daysAgo(1), createdAt: daysAgo(1) }),
    news({ title: 'New version', link: '/app-update', readAt: daysAgo(3), createdAt: daysAgo(3) }),
    news({ title: 'Strange link', link: '//evil.example', readAt: daysAgo(3), createdAt: daysAgo(4) }),
    news({ title: 'Welcome to Journey Buddy', kind: 'welcome', link: '/discover', readAt: daysAgo(5), createdAt: daysAgo(5) }),
  ], [{ id: requestId, sender: other, recipient: owner, status: 'pending', revision: 1 }]);
  await page.goto('/notifications');
  await expect(inbox(page).getByRole('listitem')).toHaveCount(6);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Notifications');
  await expect(page.locator('header[data-site-chrome]')).toBeHidden();
  await expect(inbox(page).getByRole('heading', { level: 2 })).toHaveText(['Today', 'Yesterday', 'Earlier']);
  await expect(page.getByRole('region', { name: 'Today' }).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('region', { name: 'Earlier' }).getByRole('listitem')).toHaveCount(3);
  await expect(row(page, 'It is weekend time!').getByRole('link', { name: 'View journey' })).toHaveAttribute('href', journey);
  await expect(row(page, 'Plan your next trip').getByRole('link', { name: 'Create a journey' })).toHaveAttribute('href', '/create');
  await expect(row(page, 'Welcome to Journey Buddy').getByRole('link', { name: 'Explore journeys' })).toHaveAttribute('href', '/discover');
  await expect(row(page, 'New version').getByRole('link')).toHaveCount(0);
  await expect(row(page, 'Strange link').getByRole('link')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Accept request from Test Traveler' })).toBeEnabled();
  await expect(page.getByRole('button', { name: /^Mark as read/ })).toHaveCount(0);
  for (const [width, height] of [[320, 568], [390, 844], [768, 1024]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready);
    expect(await fits(page), String(width)).toBe(true);
    const box = (await row(page, 'It is weekend time!').boundingBox())!;
    expect([Math.round(box.x), Math.round(box.width)]).toEqual([0, width]); // Edge to edge.
    for (const control of await inbox(page).locator('a, button').all()) { const size = (await control.boundingBox())!; expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(44); }
    await page.screenshot({ path: info.outputPath(`phone-notifications-${width}.png`) });
  }
  expect(errors).toEqual([]);
});

test('rows on screen are marked as read by themselves, without a reload or a jump', async ({ page, request }) => {
  await seed(request, Array.from({ length: 16 }, (_, index) => news({ title: `News ${index}`, createdAt: new Date(Date.now() - index).toISOString() })));
  const lists: string[] = [];
  page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/rpc/list_notifications')) lists.push(r.url()); });
  await page.goto('/notifications');
  await expect(tab(page, 16)).toBeVisible();
  const first = row(page, 'News 0'), time = first.locator('time'), before = (await time.boundingBox())!;
  await expect(first).toContainText('Unread');
  await expect(first).not.toContainText('Unread');
  await expect(first).toContainText('New'); // For a screen reader that gets here later.
  expect(await time.boundingBox()).toEqual(before);
  const left = await unread(request);
  expect(left).toContain('News 15'); expect(left).not.toContain('News 0');
  await expect(tab(page, left.length)).toBeVisible();
  await expect(row(page, 'News 15')).toContainText('Unread');
  await expect(inbox(page).locator('p[aria-live]')).toHaveText('');

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(row(page, 'News 15')).not.toContainText('Unread');
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 4));
  await expect(tab(page, 0)).toBeVisible();
  expect(await unread(request)).toEqual([]);
  expect(lists).toHaveLength(1);
});

test('a failed save stays quiet and the row stays unread', async ({ page, request }) => {
  await seed(request, [news({ title: 'Only one' })]);
  let tries = 0;
  await page.route('**/rpc/mark_notifications_read', route => { tries++; return route.fulfill({ status: 500, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"message":"synthetic"}' }); });
  await page.goto('/notifications');
  await expect.poll(() => tries).toBe(1);
  await page.waitForTimeout(2500);
  expect(tries).toBe(1);
  await expect(row(page, 'Only one')).toContainText('Unread');
  await expect(inbox(page).getByRole('alert')).toHaveCount(0);
  await expect(tab(page, 1)).toBeVisible();
  // Coming back to the page tries again.
  await page.unroute('**/rpc/mark_notifications_read');
  await page.reload();
  await expect.poll(() => unread(request)).toEqual([]);
  await expect(row(page, 'Only one')).not.toContainText('Unread');
  await expect(tab(page, 0)).toBeVisible();
});
