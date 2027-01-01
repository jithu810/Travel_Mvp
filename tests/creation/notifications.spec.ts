import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';

const owner = '10000000-0000-0000-0000-000000000001', other = '10000000-0000-0000-0000-000000000002';
const fresh = '10000000-0000-0000-0000-000000000003';
const names: Record<string, string> = { [owner]: 'Test Creator', [other]: 'Test Traveler', [fresh]: 'A traveler with a considerably longer display name' };
const fixture = 'http://127.0.0.1:54329/__test/connections';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

async function login(context: BrowserContext, id = owner) {
  const user = { id, aud: 'authenticated', role: 'authenticated', email: 'synthetic@example.com', app_metadata: { provider: 'email' }, user_metadata: { display_name: names[id] } };
  const access_token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.test-signature`;
  await context.addCookies([{ name: 'sb-127-auth-token', value: `base64-${encode({ access_token, refresh_token: 'test-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer', user })}`, domain: 'localhost', path: '/' }]);
}

type Row = { recipient?: string; actor?: string; kind?: 'friend_request' | 'friend_accepted'; status?: string; readAt?: string | null; age?: number };
/** One synthetic request and its notification; a bigger age is older. */
function row({ recipient = owner, actor = other, kind = 'friend_request', status = kind === 'friend_accepted' ? 'accepted' : 'pending', readAt = null, age = 0 }: Row = {}) {
  const requestId = crypto.randomUUID(), id = crypto.randomUUID();
  const [sender, to] = kind === 'friend_request' ? [actor, recipient] : [recipient, actor];
  return { request: { id: requestId, sender, recipient: to, status, revision: 1 }, notification: { id, recipient, actor, requestId, kind, readAt, createdAt: new Date(Date.UTC(2026, 11, 1) - age * 60000).toISOString() } };
}
async function seed(request: APIRequestContext, ...rows: ReturnType<typeof row>[]) {
  expect((await request.post(fixture, { data: { requests: rows.map(r => r.request), notifications: rows.map(r => r.notification) } })).ok()).toBe(true);
  return rows;
}
const many = (count: number, patch: Row = {}) => Array.from({ length: count }, (_, age) => row({ kind: 'friend_accepted', ...patch, age }));
const state = async (request: APIRequestContext) => (await request.get(fixture)).json() as Promise<{ requests: { id: string; status: string; revision: number }[]; notifications: { id: string; readAt: string | null }[] }>;

function watch(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(`${message.text()} ${message.location().url}`); });
  return errors;
}
const inbox = (page: Page) => page.getByRole('region', { name: 'Your notifications' });
const rows = (page: Page) => inbox(page).getByRole('listitem');
/** The visible bell: the header link on wide screens, the tab on phones. */
const bell = (page: Page, count: number) => page.getByRole('link', { name: count ? `Notifications, ${count} unread` : 'Notifications', exact: true });
const empty = 'No notifications yet. Buddy requests and news appear here.';
const isPhone = () => test.info().project.name === 'mobile';

/** Phones mark rows on screen as read by themselves (phone-notifications.spec.ts). Here nothing counts as on screen, so counts stay put. */
async function keepUnread(page: Page) {
  if (isPhone()) await page.addInitScript(() => { window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } } as unknown as typeof IntersectionObserver; });
}

test.beforeEach(async ({ request, page }) => { await request.delete(fixture); await keepUnread(page); });
test.afterEach(async ({ request }) => { await request.delete(fixture); });

test('signed out sees a prompt, sends no connections request, and the page is not indexed', async ({ page, request }, info) => {
  const errors = watch(page), calls: string[] = [];
  page.on('request', r => { if (/_profile_connection|_notifications/.test(r.url())) calls.push(r.url()); });
  const response = await page.goto('/notifications');
  expect(response!.headers()['x-robots-tag']).toBe('noindex, nofollow, noarchive');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sign in to see your notifications' })).toBeVisible();
  await expect(bell(page, 0)).toBeVisible();
  await page.waitForTimeout(1500); // Time for a late client request; networkidle can hang on aborted prefetches.
  const link = page.getByRole('link', { name: 'Sign in or register' });
  await expect(link).toHaveAttribute('href', '/login?next=/notifications');
  expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: info.outputPath(isPhone() ? 'phone-signed-out.png' : 'desktop-signed-out.png') });
  expect((await (await request.get('/robots.txt')).text())).toContain('Disallow: /notifications');
  await link.click();
  await expect(page).toHaveURL('/login?next=/notifications');
  expect(calls).toEqual([]);
  expect(errors).toEqual([]);
});

test('list, accept, decline and mark as read, with the badge following', async ({ page, context, request }, info) => {
  const errors = watch(page);
  const seeded = await seed(request,
    row({ actor: other, age: 0 }),
    row({ actor: fresh, age: 1 }),
    // Older history: these two were buddies before and were removed, so a new request is possible.
    row({ actor: other, kind: 'friend_accepted', status: 'removed', age: 2 }),
    row({ actor: fresh, kind: 'friend_accepted', status: 'removed', readAt: '2026-12-01T00:00:00Z', age: 3 }));
  await login(context);
  await page.goto('/notifications');
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).locator(isPhone() ? '[data-name]' : 'p.font-semibold')).toHaveText(['Test Traveler', 'New Traveler', 'Test Traveler', 'New Traveler']);
  await expect(bell(page, 3)).toBeVisible();
  await expect(bell(page, 3)).toContainText('3');
  await expect(rows(page).nth(0)).toContainText('Sent you a buddy request.');
  await expect(rows(page).nth(2)).toContainText('Accepted your buddy request.');
  await expect(rows(page).nth(2).getByRole('button', { name: /^(Accept|Decline)/ })).toHaveCount(0);
  await expect(rows(page).nth(3).getByRole('button')).toHaveCount(0);
  await expect(rows(page).nth(0).getByRole('link', { name: 'View profile of Test Traveler' })).toHaveAttribute('href', '/profile/traveler_b');
  for (const control of await inbox(page).locator('a, button').all()) {
    const box = (await control.boundingBox())!; expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }
  if (isPhone()) await page.screenshot({ path: info.outputPath('phone-list-390.png') });
  else await page.screenshot({ path: info.outputPath('desktop-list-1280.png') });

  await page.getByRole('button', { name: 'Accept request from Test Traveler' }).click();
  await expect(inbox(page)).toContainText('Request accepted.');
  await expect(rows(page).nth(0)).toContainText('This buddy request is no longer pending.');
  await expect(rows(page).nth(0)).toContainText('Unread'); // Accepting does not mark it read.
  await expect(rows(page).nth(0).getByRole('button', { name: /^(Accept|Decline)/ })).toHaveCount(0);
  await expect(rows(page).nth(0)).toBeFocused();
  await expect(bell(page, 3)).toBeVisible();

  await page.getByRole('button', { name: 'Decline request from New Traveler' }).click();
  await expect(inbox(page)).toContainText('Request declined.');
  await expect(rows(page).nth(1).getByRole('button', { name: /^(Accept|Decline)/ })).toHaveCount(0);
  await expect(bell(page, 3)).toBeVisible();

  const left = isPhone() ? 3 : 2;
  if (isPhone()) await expect(page.getByRole('button', { name: /^Mark as read/ })).toHaveCount(0);
  else {
    await rows(page).nth(0).getByRole('button', { name: 'Mark as read, notification from Test Traveler' }).click();
    await expect(inbox(page)).toContainText('Marked as read.');
    await expect(rows(page).nth(0)).not.toContainText('Unread');
  }
  await expect(bell(page, left)).toBeVisible();
  await expect(bell(page, left)).toContainText(String(left));

  const after = await state(request);
  expect(after.requests.find(r => r.id === seeded[0].request.id)).toMatchObject({ status: 'accepted', revision: 2 });
  expect(after.requests.find(r => r.id === seeded[1].request.id)).toMatchObject({ status: 'declined', revision: 2 });
  if (!isPhone()) expect(after.notifications.find(n => n.id === seeded[0].notification.id)!.readAt).not.toBeNull();
  expect(after.notifications.find(n => n.id === seeded[1].notification.id)!.readAt).toBeNull();

  // The count stays right after leaving the page, and after a full reload.
  await page.getByRole('link', { name: 'View profile of Test Traveler' }).first().click();
  await expect(page).toHaveURL('/profile/traveler_b');
  if (!isPhone()) await expect(bell(page, left)).toBeVisible();
  await page.goto('/explore');
  await expect(bell(page, left)).toBeVisible();
  expect(errors).toEqual([]);
});

test('coming back to the tab picks up a new notification', async ({ page, context, request }) => {
  const errors = watch(page);
  await login(context);
  await page.goto('/notifications');
  await expect(inbox(page)).toContainText(empty);
  await expect(bell(page, 0)).toBeVisible();
  await seed(request, row());
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(rows(page)).toHaveCount(1);
  await expect(bell(page, 1)).toBeVisible();
  expect(errors).toEqual([]);
});

test('already handled and vanished requests reload silently', async ({ page, context, request }) => {
  const errors = watch(page);
  const [first] = await seed(request, row());
  await login(context);
  await page.goto('/notifications');
  const accept = page.getByRole('button', { name: 'Accept request from Test Traveler' });
  await expect(accept).toBeEnabled();
  await seed(request, { ...first, request: { ...first.request, status: 'cancelled', revision: 2 } });
  await accept.click();
  await expect(rows(page).nth(0)).toContainText('This buddy request is no longer pending.');
  await expect(accept).toHaveCount(0);
  await expect(inbox(page).locator('p[aria-live]')).toHaveText('');
  await expect(inbox(page).getByRole('alert')).toHaveCount(0);
  expect((await state(request)).requests[0]).toMatchObject({ status: 'cancelled', revision: 2 });
  expect(errors).toEqual([]);

  // The notification itself disappears: mark as read skips it and the list just reloads.
  if (isPhone()) return;
  await request.delete(fixture);
  await page.getByRole('button', { name: /^Mark as read/ }).click();
  await expect(inbox(page)).toContainText(empty);
  await expect(inbox(page).getByRole('alert')).toHaveCount(0);
  await expect(bell(page, 0)).toBeVisible();
  expect(errors).toEqual([]);
});

test('a changed request clears the rows until the person checks again', async ({ page, context, request }) => {
  const errors = watch(page);
  const [first] = await seed(request, row());
  await login(context);
  await page.goto('/notifications');
  const accept = page.getByRole('button', { name: 'Accept request from Test Traveler' });
  await expect(accept).toBeEnabled();
  await seed(request, { ...first, request: { ...first.request, revision: 2 } });
  await accept.click();
  await expect(inbox(page).getByRole('alert')).toContainText('couldn’t be confirmed');
  await expect(rows(page)).toHaveCount(0);
  await expect(inbox(page)).not.toContainText(empty);
  await expect(inbox(page)).not.toContainText('Request accepted.');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(accept).toBeEnabled();
  expect((await state(request)).requests[0]).toMatchObject({ status: 'pending', revision: 2 });
  expect(errors.filter(e => !/status of 409.*mutate_profile_connection/.test(e))).toEqual([]);
});

test('load more, empty list, and errors with retry', async ({ page, context, request }) => {
  const errors = watch(page);
  await login(context);
  await page.goto('/notifications');
  await expect(inbox(page)).toContainText(empty);
  await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);

  await seed(request, ...many(25));
  await page.reload();
  await expect(rows(page)).toHaveCount(20);
  // A failed next page keeps the rows and offers a retry.
  await page.route('**/rpc/list_notifications', route => route.fulfill({ status: 500, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"message":"synthetic"}' }));
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(inbox(page).getByRole('alert')).toHaveText('Couldn’t load notifications. Please retry.');
  await expect(rows(page)).toHaveCount(20);
  if (!isPhone()) await expect(page.getByRole('button', { name: /^Mark as read/ }).first()).toBeDisabled();
  await page.unroute('**/rpc/list_notifications');
  await page.getByRole('button', { name: 'Retry list' }).click();
  await expect(rows(page)).toHaveCount(25);
  await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  await expect(inbox(page).getByRole('alert')).toHaveCount(0);

  await page.route('**/rpc/get_unread_notifications', route => route.fulfill({ status: 500, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"message":"synthetic"}' }));
  await page.reload();
  await expect(inbox(page).getByRole('alert')).toHaveText('Couldn’t check notifications. Please retry.');
  await expect(rows(page)).toHaveCount(0);
  await expect(inbox(page)).not.toContainText(empty);
  await page.unroute('**/rpc/get_unread_notifications');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(rows(page)).toHaveCount(20);
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(rows(page)).toHaveCount(25);
  expect(errors.filter(e => !/status of 500.*(list|get_unread)_notifications/.test(e))).toEqual([]);
});

test('each account sees only its own notifications and count', async ({ page, context, request, browser }) => {
  const errors = watch(page);
  const [mine] = await seed(request, row({ recipient: owner, actor: fresh }), row({ recipient: other, actor: owner }), row({ recipient: other, actor: fresh, age: 1 }));
  await login(context, owner);
  await page.goto('/notifications');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('New Traveler');
  await expect(bell(page, 1)).toBeVisible();

  const second = await browser.newContext({ ...test.info().project.use });
  try {
    await login(second, other);
    const theirs = await second.newPage();
    await keepUnread(theirs);
    const theirErrors = watch(theirs);
    await theirs.goto('/notifications');
    await expect(rows(theirs)).toHaveCount(2);
    await expect(rows(theirs).nth(0)).toContainText('Test Creator');
    await expect(bell(theirs, 2)).toBeVisible();
    expect(theirErrors).toEqual([]);
  } finally { await second.close(); }

  // The same browser switches account: nothing from the first one remains.
  await context.clearCookies();
  await login(context, other);
  await page.goto('/notifications');
  await expect(rows(page)).toHaveCount(2);
  await expect(bell(page, 2)).toBeVisible();
  expect((await state(request)).notifications.find(n => n.id === mine.notification.id)!.readAt).toBeNull();
  expect(errors).toEqual([]);
});

test('signing out in another tab removes the list and the badge', async ({ page, context, request }) => {
  const errors = watch(page);
  await seed(request, row());
  await login(context);
  await page.goto('/notifications');
  await expect(rows(page)).toHaveCount(1);
  const second = await context.newPage();
  await second.setViewportSize({ width: 1280, height: 720 }); // Phones hide the header's Logout on this page.
  await second.goto('/explore');
  await second.getByRole('button', { name: 'Logout' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to see your notifications' })).toBeVisible();
  await expect(inbox(page)).toHaveCount(0);
  await expect(bell(page, 0)).toBeVisible();
  await expect(bell(page, 0)).not.toContainText('1');
  expect(errors).toEqual([]);
});

test('a browser session that goes missing offers a way back', async ({ page, context, request }) => {
  const errors = watch(page);
  await seed(request, row());
  await login(context);
  // The page can't read its session, while the server still receives the cookie and knows the person.
  await page.addInitScript(() => {
    const real = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')!;
    Object.assign(window, { hideSession: true });
    Object.defineProperty(document, 'cookie', { configurable: true, get: () => (window as unknown as { hideSession: boolean }).hideSession ? '' : real.get!.call(document), set: value => real.set!.call(document, value) });
  });
  await page.goto('/notifications');
  await expect(inbox(page).getByRole('alert')).toHaveText('Your sign-in changed. Try again to check your notifications.');
  await expect(rows(page)).toHaveCount(0);
  await inbox(page).getByRole('button', { name: 'Try again' }).click();
  await expect(inbox(page).getByRole('alert')).toHaveText('Your sign-in changed. Try again to check your notifications.');
  await page.evaluate(() => { Object.assign(window, { hideSession: false }); });
  await inbox(page).getByRole('button', { name: 'Try again' }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(inbox(page).getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Accept request from Test Traveler' })).toBeEnabled();
  expect(errors).toEqual([]);
});

test('a failed account check keeps the signed-in header and the badge', async ({ page, context, request }) => {
  await seed(request, row());
  await login(context);
  let failed = 0;
  await page.route('**/auth/v1/user', route => { failed++; return route.abort(); });
  await page.goto('/explore');
  await expect(bell(page, 1)).toBeVisible();
  await expect.poll(() => failed).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  await expect(bell(page, 1)).toBeVisible();
  if (isPhone()) await expect(page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Account', exact: true })).toBeVisible();
  else await expect(page.getByRole('link', { name: 'Your profile' })).toBeVisible();
});

test('more than 99 unread shows 99+ and keeps the real number in the name', async ({ page, context, request }) => {
  const errors = watch(page);
  await seed(request, ...many(120));
  await login(context);
  await page.goto('/explore'); // The header reads the count itself here.
  await expect(bell(page, 120)).toBeVisible();
  await expect(bell(page, 120).getByText('99+', { exact: true })).toBeVisible();
  await page.goto('/notifications');
  await expect(rows(page)).toHaveCount(20);
  await expect(bell(page, 120).getByText('99+', { exact: true })).toBeVisible();
  if (isPhone()) return;
  await page.getByRole('button', { name: /^Mark as read/ }).first().click();
  await expect(bell(page, 119)).toBeVisible();
  expect(errors).toEqual([]);
});

test('phone bar fits five tabs at 320, 390 and 430, full and compact', async ({ page, context, request }, info) => {
  test.skip(info.project.name !== 'mobile', 'The bottom bar is for phones only.');
  test.setTimeout(120000);
  const errors = watch(page);
  await seed(request, ...many(120));
  await login(context);
  const nav = page.getByRole('navigation', { name: 'Mobile navigation' }), bar = nav.locator('> div');
  const targets = async () => {
    for (const link of await nav.getByRole('link').all()) { const box = (await link.boundingBox())!; expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44); }
  };
  for (const [width, height] of [[320, 568], [390, 664], [430, 932]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/notifications');
    await expect(rows(page)).toHaveCount(20);
    await expect(nav.getByRole('link')).toHaveCount(5);
    await expect(nav.locator('[aria-current]')).toHaveAccessibleName('Notifications, 120 unread');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    const measured = await nav.getByRole('link').evaluateAll(links => links.map(link => {
      const label = link.lastElementChild as HTMLElement, range = document.createRange();
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect(), column = link.getBoundingClientRect(), style = getComputedStyle(label);
      return { label: label.textContent, textWidth: text.width, columnWidth: column.width, left: text.left, right: text.right, columnLeft: column.left, columnRight: column.right,
        scrollWidth: label.scrollWidth, clientWidth: label.clientWidth, font: `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`, // The family list also names a local fallback face, so look for the real web font itself.
        loaded: [...document.fonts].some(face => face.family.replace(/"/g, '') === style.fontFamily.split(',')[0].replace(/"/g, '') && face.status === 'loaded') };
    }));
    const tab = measured.find(m => m.label === 'Notifications')!;
    console.log(`LABEL ${width}: text ${tab.textWidth.toFixed(2)} px, column ${tab.columnWidth.toFixed(2)} px, scrollWidth ${tab.scrollWidth}, clientWidth ${tab.clientWidth}, font ${tab.font}, loaded ${tab.loaded}`);
    for (const m of measured) {
      expect(m.loaded).toBe(true);
      expect(m.scrollWidth, `${m.label} at ${width}`).toBeLessThanOrEqual(m.clientWidth);
      expect(m.left, `${m.label} at ${width}`).toBeGreaterThanOrEqual(m.columnLeft - 0.5);
      expect(m.right, `${m.label} at ${width}`).toBeLessThanOrEqual(m.columnRight + 0.5);
    }
    await targets();
    const badge = (await nav.getByText('99+', { exact: true }).boundingBox())!, outer = (await bar.boundingBox())!;
    expect(badge.x + badge.width).toBeLessThanOrEqual(outer.x + outer.width);
    expect(outer.x).toBeGreaterThanOrEqual(0); expect(outer.x + outer.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (width === 320) await page.screenshot({ path: info.outputPath('phone-320-bar-full.png') });

    await page.evaluate(() => scrollTo(0, 90));
    await expect(nav).toHaveAttribute('data-compact', 'true');
    await page.waitForTimeout(300);
    expect(Math.round((await bar.boundingBox())!.width)).toBe(262);
    await targets();
    if (width === 320) await page.screenshot({ path: info.outputPath('phone-320-bar-compact.png') });
  }
  expect(errors).toEqual([]);
});

test('desktop header at 768 with a long name does not overflow', async ({ page, context, request }, info) => {
  test.skip(info.project.name !== 'desktop', 'Wide screens only.');
  const errors = watch(page);
  await seed(request, ...many(120, { recipient: fresh }));
  await login(context, fresh);
  await page.setViewportSize({ width: 768, height: 700 });
  const header = page.locator('header[data-site-chrome]');
  for (const path of ['/explore', '/notifications']) {
    await page.goto(path);
    await expect(bell(page, 120)).toBeVisible();
    await expect(header.getByRole('button', { name: 'Logout' })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path).toBe(true);
    const size = (await bell(page, 120).boundingBox())!;
    expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(44);
    const boxes = await header.locator('a:visible, button:visible').evaluateAll(elements => elements.map(element => { const r = element.getBoundingClientRect(); return { name: element.getAttribute('aria-label') || element.textContent, x: r.x, y: r.y, right: r.right, bottom: r.bottom }; }));
    for (const [index, a] of boxes.entries()) {
      expect(a.x, `${a.name} on ${path}`).toBeGreaterThanOrEqual(0);
      expect(a.right, `${a.name} on ${path}`).toBeLessThanOrEqual(768);
      for (const b of boxes.slice(index + 1)) expect(a.x < b.right - 0.5 && b.x < a.right - 0.5 && a.y < b.bottom - 0.5 && b.y < a.bottom - 0.5, `${a.name} overlaps ${b.name} on ${path}`).toBe(false);
    }
  }
  await page.screenshot({ path: info.outputPath('desktop-768-header.png'), clip: { x: 0, y: 0, width: 768, height: 220 } });
  expect(errors).toEqual([]);
});
