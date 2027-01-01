import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';

// "Report this journey" in the phone About panel, and its API. Synthetic users and text only.
const owner = '10000000-0000-0000-0000-000000000001', other = '10000000-0000-0000-0000-000000000002';
const site = 'http://localhost:3200', fixture = 'http://127.0.0.1:54329';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const session = (sub: string) => {
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  const access_token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub, role: 'authenticated', exp: expires_at })}.test-signature`;
  const user = { id: sub, aud: 'authenticated', role: 'authenticated', email: 'synthetic@example.com', app_metadata: { provider: 'email' }, user_metadata: { display_name: 'Test Traveler' } };
  return { access_token, refresh_token: 'test-refresh', expires_at, expires_in: 3600, token_type: 'bearer', user };
};
const cookieValue = (sub: string) => `base64-${encode(session(sub))}`;
const ownerHeaders = { Authorization: `Bearer ${session(owner).access_token}` };
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'authorization,apikey,content-type,x-client-info,x-supabase-api-version' };

const seeded: string[] = [];
async function seed(request: APIRequestContext, status: 'published' | 'draft' = 'published') {
  const id = crypto.randomUUID();
  const response = await request.post(`${fixture}/rest/v1/rpc/save_journey`, { headers: ownerHeaders, data: { payload: { id, title: 'Synthetic tea hills walk', description: 'Two slow days in the hills.', destination_slug: 'munnar', traveler_type: 'friends', duration_days: 2, status, updated_at: null, cover_image_path: '/images/munnar.jpg',
    stops: [{ id: crypto.randomUUID(), sequence: 1, name: 'Synthetic stop', description: 'Notes.', latitude: 10.095, longitude: 77.06, photo_path: null, rating: null, day_number: 1 }] } } });
  expect(response.ok()).toBe(true);
  seeded.push(id);
  return id;
}
type Report = { reporter: string; target: string; reason: string; details: string | null };
const reports = async (request: APIRequestContext) => (await (await request.get(`${fixture}/__test/reports`)).json()) as Report[];
const signIn = (context: BrowserContext, sub: string) => context.addCookies([{ name: 'sb-127-auth-token', value: cookieValue(sub), domain: 'localhost', path: '/' }]);
async function mockLogin(page: Page, sub: string) {
  await page.route('**/auth/v1/token**', route => route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 204, headers: cors })
    : route.fulfill({ headers: cors, json: session(sub) }));
}
async function logIn(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Log in to continue' });
  await dialog.getByLabel('Email', { exact: true }).fill('synthetic@example.com');
  await dialog.getByLabel('Password', { exact: true }).fill('synthetic-password');
  await dialog.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

const about = (page: Page) => page.getByRole('dialog', { name: 'About this journey' });
const reportButton = (page: Page) => about(page).getByRole('button', { name: 'Report this journey' });
const detailsBox = (page: Page) => page.getByRole('textbox', { name: 'Report details, optional' });
const sendButton = (page: Page) => page.getByRole('button', { name: 'Send report' });
const reason = (page: Page, name: string) => page.getByRole('radio', { name });
const sentNote = (page: Page) => about(page).getByRole('status').filter({ hasText: 'Thanks. Your report was sent.' });
async function openAbout(page: Page, id: string) {
  await page.goto(`/journey/${id}`);
  // A tap before hydration does nothing, so it is repeated until the panel opens.
  await expect(async () => {
    await page.getByRole('button', { name: 'About this journey' }).click({ timeout: 2000 });
    await expect(about(page)).toBeVisible({ timeout: 1000 });
  }).toPass();
}
/** No sideways scrolling in the page or anywhere in the panel. */
const overflowing = (page: Page) => page.evaluate(() => {
  const inside = [...document.querySelectorAll('dialog[open], dialog[open] *')].filter(element => !element.classList.contains('sr-only') && element.clientWidth > 1 && getComputedStyle(element).overflowX !== 'visible' && element.scrollWidth > element.clientWidth + 1);
  const outside = [...document.querySelectorAll('dialog[open] *')].filter(element => { const box = element.getBoundingClientRect(); return box.width > 1 && (box.left < -1 || box.right > innerWidth + 1); });
  return [...(document.documentElement.scrollWidth > innerWidth ? ['page'] : []), ...[...inside, ...outside].map(element => `${element.tagName}.${element.className}`)];
});

test.beforeEach(async ({ request, context }, info) => {
  test.skip(info.project.name !== 'mobile', 'The app-like journey page is for phones only.');
  await context.route(/^https?:\/\/(?!(localhost|127\.0\.0\.1)[:/])/, route => route.abort());
  await request.delete(`${fixture}/__test/reports`);
});
test.afterEach(async ({ request }) => {
  await request.delete(`${fixture}/__test/reports`);
  for (const id of seeded.splice(0)) await request.delete(`${fixture}/rest/v1/journeys?id=eq.${id}`, { headers: ownerHeaders });
});

test('another traveler sends one report from About, and Cancel sends nothing', async ({ page, context, request }, info) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const id = await seed(request);
  await signIn(context, other);

  for (const [width, height] of [[320, 568], [390, 664]]) {
    await page.setViewportSize({ width, height });
    await openAbout(page, id);
    await reportButton(page).click();
    await expect(page.getByRole('heading', { name: 'Report this journey' })).toBeFocused();
    await expect(page.getByRole('radio')).toHaveCount(4);
    await expect(sendButton(page)).toBeDisabled();
    await page.getByText('Something else', { exact: true }).click();
    await expect(reason(page, 'Something else')).toBeChecked();
    await expect(sendButton(page)).toBeEnabled();
    await detailsBox(page).fill('x'.repeat(501));
    expect((await detailsBox(page).inputValue()).length).toBe(500);
    await detailsBox(page).fill(`Synthetic${'-unbroken'.repeat(30)}`);
    expect(await overflowing(page), `${width}x${height}`).toEqual([]);
    for (const button of [page.getByRole('button', { name: 'Cancel' }), sendButton(page)]) {
      await button.scrollIntoViewIfNeeded();
      await expect(button).toBeInViewport({ ratio: 1 });
      await button.click({ trial: true });
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({ path: info.outputPath(`report-form-${width}x${height}.png`) });
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(detailsBox(page)).toHaveCount(0);
    await expect(reportButton(page)).toBeVisible();
    expect(await reports(request)).toEqual([]);
  }

  for (const [width, height] of [[320, 568], [390, 664]]) {
    await request.delete(`${fixture}/__test/reports`);
    await page.setViewportSize({ width, height });
    await openAbout(page, id);
    await reportButton(page).click();
    await page.getByText('Harassment', { exact: true }).click();
    await detailsBox(page).fill('  Synthetic report details.  ');
    await sendButton(page).click();
    await expect(sentNote(page)).toBeVisible();
    await expect(sentNote(page)).toBeInViewport();
    await expect(sendButton(page)).toHaveCount(0);
    await expect(reportButton(page)).toHaveCount(0);
    expect(await overflowing(page), `sent ${width}x${height}`).toEqual([]);
    await page.screenshot({ path: info.outputPath(`report-sent-${width}x${height}.png`) });
    expect(await reports(request)).toEqual([{ reporter: other, target: id, reason: 'harassment', details: 'Synthetic report details.' }]);
  }
  expect(errors).toEqual([]);
});

test('your own published journey and your draft have no report button', async ({ page, context, request }) => {
  const published = await seed(request), draft = await seed(request, 'draft');
  await signIn(context, owner);
  for (const id of [published, draft]) {
    await openAbout(page, id);
    await expect(about(page)).toContainText('Two slow days in the hills.');
    await expect(page.getByRole('button', { name: 'Report this journey' })).toHaveCount(0);
  }
});

test('logged out: log in, land on the form with the panel still open, and send', async ({ page, request }, info) => {
  const id = await seed(request);
  await mockLogin(page, other);
  await openAbout(page, id);
  await reportButton(page).click();
  const login = page.getByRole('dialog', { name: 'Log in to continue' });
  await expect(login).toContainText('Sign in to report this journey.');
  await expect(detailsBox(page)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('report-login.png') });
  await logIn(page);
  // Let any page refresh that the login started finish before looking.
  await page.waitForTimeout(3000);
  await page.screenshot({ path: info.outputPath('report-after-login.png') });
  await expect(about(page), 'About panel stays open after login').toBeVisible();
  await expect(detailsBox(page), 'report form opens after login').toBeVisible();
  await page.getByText('Spam', { exact: true }).click();
  await sendButton(page).click();
  await expect(sentNote(page)).toBeVisible();
  expect(await reports(request)).toEqual([{ reporter: other, target: id, reason: 'spam', details: null }]);
});

for (const [how, dismiss] of [
  ['Close login', (page: Page) => page.getByRole('button', { name: 'Close login' }).click()],
  ['Continue Exploring', (page: Page) => page.getByRole('button', { name: 'Continue Exploring' }).click()],
  ['Escape', (page: Page) => page.keyboard.press('Escape')],
] as const) {
  test(`logged out: ${how} closes only the login dialog`, async ({ page, request }) => {
    const id = await seed(request);
    await openAbout(page, id);
    await reportButton(page).click();
    await expect(page.getByRole('dialog', { name: 'Log in to continue' })).toBeVisible();
    await dismiss(page);
    await expect(page.getByRole('dialog', { name: 'Log in to continue' })).toHaveCount(0);
    await page.waitForTimeout(500);
    await expect(about(page), 'About panel stays open').toBeVisible();
    await expect(reportButton(page)).toBeVisible();
    expect(await reports(request)).toEqual([]);
  });
}

test('a failed send keeps the reason and text, and retry works', async ({ page, context, request }, info) => {
  const id = await seed(request);
  await signIn(context, other);
  await openAbout(page, id);
  await reportButton(page).click();
  await page.getByText('Inappropriate', { exact: true }).click();
  await detailsBox(page).fill('Synthetic retry text.');
  const path = '**/api/journeys/*/report';
  const failures = [
    { status: 503, json: { error: 'Couldn’t send the report. Please try again.' }, shows: 'Couldn’t send the report. Please try again.' },
    { status: 429, json: { error: 'You’ve sent a lot of reports. Please try again later.' }, shows: 'You’ve sent a lot of reports.' },
    { status: 503, body: '<html>not json</html>', shows: 'Couldn’t send the report. Please try again.' },
    { abort: true, shows: 'Check your connection' },
  ];
  for (const { shows, abort, ...answer } of failures) {
    await page.route(path, route => abort ? route.abort() : route.fulfill(answer));
    await sendButton(page).click();
    await expect(about(page).getByRole('alert')).toContainText(shows);
    await expect(reason(page, 'Inappropriate')).toBeChecked();
    await expect(detailsBox(page)).toHaveValue('Synthetic retry text.');
    await expect(sendButton(page)).toBeEnabled();
    await page.unroute(path);
  }
  await page.screenshot({ path: info.outputPath('report-failed.png') });
  expect(await reports(request)).toEqual([]);
  await sendButton(page).click();
  await expect(sentNote(page)).toBeVisible();
  await expect(about(page).getByRole('alert')).toHaveCount(0);
  expect(await reports(request)).toEqual([{ reporter: other, target: id, reason: 'inappropriate', details: 'Synthetic retry text.' }]);
});

test('a 401 while sending reopens login and keeps the reason and text', async ({ page, context, request }) => {
  const id = await seed(request);
  await signIn(context, other);
  await mockLogin(page, other);
  await openAbout(page, id);
  await reportButton(page).click();
  await page.getByText('Spam', { exact: true }).click();
  await detailsBox(page).fill('Synthetic text kept over login.');
  const path = '**/api/journeys/*/report';
  await page.route(path, route => route.fulfill({ status: 401, json: { error: 'Please log in to continue.' } }));
  await sendButton(page).click();
  await expect(page.getByRole('dialog', { name: 'Log in to continue' })).toBeVisible();
  await page.unroute(path);
  await logIn(page);
  await page.waitForTimeout(2000);
  await expect(reason(page, 'Spam')).toBeChecked();
  await expect(detailsBox(page)).toHaveValue('Synthetic text kept over login.');
  await sendButton(page).click();
  await expect(sentNote(page)).toBeVisible();
  expect(await reports(request)).toEqual([{ reporter: other, target: id, reason: 'spam', details: 'Synthetic text kept over login.' }]);
});

test('the report API checks login, origin and input, and never echoes the details', async ({ request }) => {
  const id = await seed(request), draft = await seed(request, 'draft');
  const secret = 'SYNTHETIC-PRIVATE-DETAILS';
  const valid = { reason: 'spam', details: secret };
  const post = async (status: number, { target = id, sub = other as string | null, origin = site as string | null, data = valid as object | Buffer } = {}, label = '') => {
    const response = await request.post(`${site}/api/journeys/${target}/report`, { headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}), ...(sub ? { Cookie: `sb-127-auth-token=${cookieValue(sub)}` } : {}) }, data });
    const text = await response.text();
    expect(response.status(), `${label} ${text}`).toBe(status);
    expect(text, label).not.toContain(secret);
    expect(response.headers()['cache-control'] ?? '', label).toContain(status === 403 ? '' : 'no-store');
    return JSON.parse(text) as { reported?: boolean; error?: string };
  };

  await post(401, { sub: null }, 'no login');
  await post(403, { origin: null }, 'no origin');
  await post(403, { origin: 'https://attacker.example' }, 'foreign origin');
  await post(400, { data: { details: secret } }, 'missing reason');
  await post(400, { data: { reason: 'rude', details: secret } }, 'unknown reason');
  await post(400, { data: { reason: 'spam', details: secret.padEnd(501, 'x') } }, '501 characters');
  await post(400, { data: { reason: 'spam', details: { text: secret } } }, 'object details');
  await post(400, { data: { reason: 'spam', details: [secret] } }, 'array details');
  await post(400, { data: { reason: 'spam', details: 7 } }, 'number details');
  await post(400, { data: Buffer.from(`{"reason":"spam","details":"${secret}`) }, 'invalid JSON');
  await post(400, { data: Buffer.from('null') }, 'null body');
  await post(400, { target: 'not-a-uuid' }, 'bad id');
  await post(400, { sub: owner }, 'own journey');
  await post(404, { target: crypto.randomUUID() }, 'unknown journey');
  await post(404, { target: draft }, 'draft');
  expect(await reports(request)).toEqual([]);

  expect(await post(200, { data: { reason: 'spam', details: secret.padEnd(500, 'x') } }, '500 characters')).toEqual({ reported: true });
  expect(await post(200, { data: { reason: 'other', details: 'Synthetic second try.' } }, 'repeat')).toEqual({ reported: true });
  expect(await reports(request)).toEqual([{ reporter: other, target: id, reason: 'spam', details: secret.padEnd(500, 'x') }]);
});
