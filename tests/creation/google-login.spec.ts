import { expect, test, type Page, type Route } from '@playwright/test';
import { safeNext } from '../../src/lib/auth/redirect';

// Nothing here reaches Google or a hosted Supabase: the authorize navigation is intercepted
// and every request that is not for this machine is aborted.
const failedText = 'Google login didn’t finish. Try again, or log in with your email.';
const confirmationText = 'The confirmation link could not be verified. Try the newest email link or log in if already confirmed.';
const startText = 'We couldn’t open Google. Check your connection and try again.';
const journey = '/journey/demo-goa-couple';
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'authorization,apikey,content-type,x-client-info,x-supabase-api-version' };

const google = (page: Page) => page.getByRole('button', { name: 'Continue with Google', exact: true });
const opening = (page: Page) => page.getByRole('button', { name: 'Opening Google…', exact: true });
// Next.js adds an empty route announcer with the alert role, so alerts are picked by their place.
const pageAlert = (page: Page) => page.locator('[data-phone-screen] > [role="alert"]');
const signUp = (page: Page) => page.getByRole('button', { name: 'New to Journey? Sign up' });

test.beforeEach(async ({ context }) => {
  await context.route(/^https?:\/\/(?!(localhost|127\.0\.0\.1)[:/])/, route => route.abort());
});

/** Records every trip to the authorize endpoint. A 204 answer keeps the browser on the app's page. */
async function interceptAuthorize(page: Page, answer: (route: Route) => Promise<void> = route => route.fulfill({ status: 204 })) {
  const visits: URL[] = [];
  await page.route('**/auth/v1/authorize**', route => {
    visits.push(new URL(route.request().url()));
    return answer(route);
  });
  return visits;
}

async function expectAuthorize(visits: URL[], next: string, count = 1) {
  await expect.poll(() => visits.length).toBe(count);
  const url = visits[count - 1];
  // Fixed, because the browser may already be on the stand-in for Google.
  const origin = 'http://localhost:3200';
  expect(url.origin).toBe('http://127.0.0.1:54329');
  expect(url.pathname).toBe('/auth/v1/authorize');
  expect(url.searchParams.get('provider')).toBe('google');
  expect(url.searchParams.get('prompt')).toBe('select_account');
  expect(url.searchParams.get('code_challenge_method')).toBe('s256');
  expect(url.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
  expect(url.searchParams.get('redirect_to')).toBe(`${origin}/auth/callback?from=google&next=${encodeURIComponent(next)}`);
}

test('login and sign-up both offer Google and return to the requested page', async ({ page }) => {
  const visits = await interceptAuthorize(page);
  const other: string[] = [];
  page.on('request', request => { if (/\/auth\/v1\/(token|signup)/.test(request.url())) other.push(request.url()); });
  await page.goto('/login?next=/saved');
  await expect(google(page)).toBeEnabled();
  await expect(google(page)).toHaveAttribute('type', 'button');
  await expect(page.getByText('Google sign-up is not available yet.')).toHaveCount(0);
  // The required email and password are empty: Google must not depend on them.
  await google(page).click();
  await expectAuthorize(visits, '/saved');
  await expect(opening(page)).toBeDisabled();

  await page.reload();
  await signUp(page).click();
  await expect(google(page)).toBeEnabled();
  await google(page).click();
  await expectAuthorize(visits, '/saved', 2);
  expect(other).toEqual([]);
});

test('without a destination Google returns to the profile', async ({ page }) => {
  const visits = await interceptAuthorize(page);
  await page.goto('/login');
  await google(page).click();
  await expectAuthorize(visits, '/profile');
});

for (const [name, value] of [['an absolute URL', 'https://example.com'], ['a protocol-relative URL', '//example.com'], ['a backslash URL', '/\\example.com'], ['a tab before another site', '/\t/example.com']]) {
  test(`${name} as next never leaves the site`, async ({ page, request }) => {
    const visits = await interceptAuthorize(page);
    await page.goto(`/login?next=${encodeURIComponent(value)}`);
    await google(page).click();
    await expectAuthorize(visits, '/profile');

    for (const [query, target] of [['from=google&error=access_denied', '/login?error=google&next=%2Fprofile'], ['from=google&code=synthetic-code', '/login?error=google&next=%2Fprofile'], ['error=access_denied', '/login?error=confirmation']]) {
      const response = await request.get(`/auth/callback?${query}&next=${encodeURIComponent(value)}`, { maxRedirects: 0 });
      expect(response.status()).toBe(307);
      const location = new URL(response.headers().location, 'http://localhost:3200');
      expect(location.origin).toBe('http://localhost:3200');
      expect(location.pathname + location.search).toBe(target);
    }
  });
}

test('return destinations with tabs or line breaks stay inside the application', () => {
  // URL parsing drops tabs and line breaks, which would turn these into //example.com.
  for (const value of ['/\t/example.com', '/\n/example.com', '/\r/example.com']) {
    expect(new URL(safeNext(value), 'http://localhost:3200').origin, JSON.stringify(value)).toBe('http://localhost:3200');
  }
});

test('a tab inside next cannot send a logged-in user to another site', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Same redirect code on every screen.');
  const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'google@example.test' };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: user.id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
  await page.route('**/auth/v1/token**', route => route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 204, headers: cors })
    : route.fulfill({ headers: cors, json: { access_token: token, refresh_token: 'synthetic', token_type: 'bearer', expires_in: 3600, user } }));
  // Stands in for the other site, so it is never contacted.
  const outside: string[] = [];
  await page.route(/^https?:\/\/example\.com\//, route => { outside.push(route.request().url()); return route.fulfill({ body: 'outside' }); });
  await page.goto('/login?next=%2F%09%2Fexample.com');
  await page.getByLabel('Email', { exact: true }).fill(user.email);
  await page.getByLabel('Password', { exact: true }).fill('synthetic-password');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect.poll(() => page.url()).not.toContain('/login');
  await page.waitForLoadState();
  expect(outside).toEqual([]);
});

test('a cancelled Google login explains itself, cleans the URL and keeps the destination', async ({ page }) => {
  const visits = await interceptAuthorize(page);
  await page.goto('/auth/callback?from=google&error=access_denied&error_code=access_denied&error_description=synthetic-cancel&next=/saved');
  await expect(page).toHaveURL('/login?error=google&next=%2Fsaved');
  await expect(pageAlert(page)).toHaveText(failedText);
  await expect(page.getByText('synthetic-cancel')).toHaveCount(0);
  await google(page).click();
  await expectAuthorize(visits, '/saved');
});

test('the browser that started Google keeps a verifier, and a refused code is removed from the URL', async ({ page, context }) => {
  await interceptAuthorize(page);
  await page.goto('/login?next=/saved');
  await google(page).click();
  await expect.poll(async () => (await context.cookies()).some(cookie => cookie.name.endsWith('auth-token-code-verifier'))).toBe(true);
  // The fixture has no token endpoint, so the server-side exchange is refused.
  await page.goto('/auth/callback?from=google&code=synthetic-code&next=/saved');
  await expect(page).toHaveURL('/login?error=google&next=%2Fsaved');
  await expect(pageAlert(page)).toHaveText(failedText);
  expect((await context.cookies()).some(cookie => /-auth-token(\.\d+)?$/.test(cookie.name))).toBe(false);
});

test('a code arriving without a verifier is removed from the URL', async ({ page }) => {
  await page.goto('/auth/callback?from=google&code=synthetic-code&next=/saved');
  await expect(page).toHaveURL('/login?error=google&next=%2Fsaved');
  await expect(pageAlert(page)).toHaveText(failedText);
});

test('a failed email confirmation keeps its own message', async ({ page }) => {
  for (const query of ['', '?error=access_denied&next=/saved', '?code=synthetic-code&next=/saved', '?from=other&error=access_denied']) {
    await page.goto(`/auth/callback${query}`);
    await expect(page).toHaveURL('/login?error=confirmation');
    await expect(pageAlert(page)).toHaveText(confirmationText);
  }
});

test('going back from Google leaves the button usable', async ({ page }) => {
  const visits = await interceptAuthorize(page, route => route.fulfill({ contentType: 'text/html', body: '<h1>Stand-in for Google</h1>' }));
  await page.goto('/login?next=/saved');
  await google(page).click();
  await expect(page.getByRole('heading', { name: 'Stand-in for Google' })).toBeVisible();
  await page.goBack();
  await expect(google(page)).toBeEnabled();
  await google(page).click();
  await expectAuthorize(visits, '/saved', 2);
});

// Test browsers do not keep pages in the back/forward cache, so the restore event is sent by hand.
test('a page restored from the back/forward cache enables the button again', async ({ page }) => {
  const visits = await interceptAuthorize(page);
  await page.goto('/login');
  await google(page).click();
  await expect.poll(() => visits.length).toBe(1);
  await expect(opening(page)).toBeDisabled();
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false })));
  await expect(opening(page)).toBeDisabled();
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await expect(google(page)).toBeEnabled();
});

test('a stopped page load gives the button back after ten seconds', async ({ page }) => {
  await page.clock.install();
  const visits = await interceptAuthorize(page);
  await page.goto('/login');
  await google(page).click();
  await expect.poll(() => visits.length).toBe(1);
  await expect(opening(page)).toBeDisabled();
  await page.clock.fastForward(10000);
  await expect(google(page)).toBeEnabled();
});

// Forced fault: the browser refuses to store the PKCE verifier.
test('a login that cannot start shows an alert and can be retried', async ({ page }) => {
  const visits = await interceptAuthorize(page);
  await page.goto('/login');
  await expect(google(page)).toBeEnabled();
  await page.evaluate(() => Object.defineProperty(document, 'cookie', { configurable: true, get: () => '', set: () => { throw new DOMException('synthetic', 'SecurityError'); } }));
  await google(page).click();
  const failed = page.locator('form').getByRole('alert').filter({ hasText: startText });
  await expect(failed).toBeVisible();
  await expect(google(page)).toBeEnabled();
  expect(visits).toEqual([]);
  await page.evaluate(() => { delete (document as unknown as { cookie?: string }).cookie; });
  await google(page).click();
  await expect.poll(() => visits.length).toBe(1);
  await expect(failed).toHaveCount(0);
});

test('Google waits while an email login is in progress', async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/auth/v1/token**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    await held;
    return route.fulfill({ status: 400, headers: cors, json: { error: 'invalid_grant', error_description: 'Invalid login credentials' } });
  });
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill('google@example.test');
  await page.getByLabel('Password', { exact: true }).fill('synthetic-password');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(google(page)).toBeDisabled();
  release();
  await expect(google(page)).toBeEnabled();
});

test('the journey login pop-up offers Google and returns to the journey', async ({ page }, info) => {
  const visits = await interceptAuthorize(page);
  await page.goto(`${journey}?view=synthetic`);
  await page.getByRole('button', { name: info.project.name === 'mobile' ? 'Save journey' : 'Save', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Log in to continue' });
  await expect(google(page)).toBeEnabled();
  await dialog.getByRole('button', { name: 'New to Journey? Sign up' }).click();
  await expect(dialog.getByRole('button', { name: 'Continue with Google' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Continue with Google' }).click();
  await expectAuthorize(visits, `${journey}?view=synthetic`);
});

test('the Google button fits narrow phones and a portrait tablet', async ({ page }, info) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await interceptAuthorize(page);
  const check = async (name: string) => {
    const { width } = page.viewportSize()!;
    const button = page.locator('form button').filter({ hasText: /Google/ });
    await button.scrollIntoViewIfNeeded();
    const box = (await button.boundingBox())!;
    expect(box.x, name).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, name).toBeLessThanOrEqual(width);
    expect(box.height, name).toBeGreaterThanOrEqual(44);
    expect(await button.evaluate(element => element.scrollWidth <= element.clientWidth), name).toBe(true);
    // Compared with the requested width: a mobile viewport widens innerWidth to fit overflow.
    expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  };
  for (const [width, height] of [[320, 568], [390, 664], [834, 1112]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/login');
    await check('login');
    await signUp(page).click();
    await check('signup');
    await page.goto('/login?error=google&next=%2Fsaved');
    await expect(pageAlert(page)).toHaveText(failedText);
    await check('cancelled');
    await google(page).click();
    await expect(opening(page)).toBeDisabled();
    await check('opening');
    await page.reload();
    await page.evaluate(() => Object.defineProperty(document, 'cookie', { configurable: true, get: () => '', set: () => { throw new DOMException('synthetic', 'SecurityError'); } }));
    await google(page).click();
    await expect(page.getByText(startText)).toBeVisible();
    await check('cannot-start');
    await page.goto(journey);
    await page.getByRole('button', { name: 'Save journey' }).click();
    const dialog = page.getByRole('dialog', { name: 'Log in to continue' });
    await expect(google(page)).toBeVisible();
    await check('dialog');
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth), `dialog-${width}`).toBe(true);
  }
  expect(errors).toEqual([]);
});
