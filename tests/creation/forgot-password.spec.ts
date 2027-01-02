import { expect, test, type Page, type Route } from '@playwright/test';
import { newPasswordProblem, passwordStrength } from '../../src/lib/auth/password';

const token = 'pkce_synthetic-recovery-token';
const link = `/reset-password#token_hash=${token}`;
const password = 'violet-Harbor-42-mantle';
const other = 'cedar-Lantern-77-pebble';
const tooLong = 'This password is too long. Use a shorter one.';
const differ = 'Choose a password that is different from your old one.';
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS', 'access-control-allow-headers': 'authorization,apikey,content-type,x-client-info,x-supabase-api-version' };

const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'reset@example.test' };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const accessToken = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: user.id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.synthetic`;
const session = { access_token: accessToken, refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, user };

type Reply = { status?: number; code?: string } | 'lost';
type Call = { method: string; path: string; scope: string | null; body: Record<string, unknown> | null; authorization: string | undefined };

/** Mocks every Auth request. Replies are used in order per endpoint; the default is success. */
async function mockAuth(page: Page, replies: Partial<Record<'verify' | 'user' | 'logout' | 'recover' | 'signup', Reply[]>> = {}) {
  const calls: Call[] = [];
  await page.route('**/auth/v1/**', async (route: Route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const url = new URL(request.url());
    const path = url.pathname.replace('/auth/v1/', '') as keyof typeof replies;
    calls.push({ method: request.method(), path, scope: url.searchParams.get('scope'), body: request.postData() ? request.postDataJSON() : null, authorization: request.headers().authorization });
    const reply = replies[path]?.shift();
    if (reply === 'lost') return route.abort();
    if (reply?.code) return route.fulfill({ status: reply.status ?? 422, headers: cors, json: { code: reply.status ?? 422, error_code: reply.code, msg: 'synthetic', ...(reply.code === 'weak_password' ? { weak_password: { reasons: ['length'] } } : {}) } });
    if (reply?.status) return route.fulfill({ status: reply.status, headers: cors, json: { msg: 'synthetic' } });
    if (path === 'verify') return route.fulfill({ headers: cors, json: session });
    if (path === 'user') return route.fulfill({ headers: cors, json: user });
    if (path === 'logout') return route.fulfill({ status: 204, headers: cors });
    if (path === 'signup') return route.fulfill({ headers: cors, json: { ...user, identities: [] } });
    return route.fulfill({ headers: cors, json: {} });
  });
  const of = (path: string) => calls.filter(call => call.path === path);
  return { calls, of, steps: () => calls.map(call => `${call.method} ${call.path}`) };
}

/** Everything a server or log could see in a URL: fragments are never sent, so they are dropped. */
function watchSentUrls(page: Page) {
  const sent: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    sent.push(url.origin + url.pathname + url.search, request.headers().referer ?? '');
  });
  return sent;
}

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const alert = (page: Page) => page.locator('article').getByRole('alert');
const save = (page: Page) => page.getByRole('button', { name: 'Save password' });

async function enter(page: Page, value: string, confirmation = value) {
  await page.getByLabel('New password', { exact: true }).fill(value);
  await page.getByLabel('Confirm password', { exact: true }).fill(confirmation);
  await save(page).click();
}

async function expectInvalid(page: Page) {
  await expect(heading(page)).toHaveText('This link can’t be used');
  await expect(page.locator('article').getByRole('link', { name: 'Send a new link' })).toHaveAttribute('href', '/forgot-password');
  await expect(save(page)).toHaveCount(0);
}

const storedSessions = async (page: Page) => [
  ...(await page.context().cookies()).map(cookie => cookie.name),
  ...await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]),
].filter(name => name.startsWith('sb-'));

test.describe('password rules', () => {
  test('strength guide', () => {
    expect(passwordStrength('')).toEqual({ score: 0, label: '' });
    for (const weak of ['a', 'Password123', 'aaaaaaaa', '12345678', 'qwertyqwerty', 'violetsea', 'Tq7!mz']) expect(passwordStrength(weak), weak).toEqual({ score: 1, label: 'Weak' });
    expect(passwordStrength('violetsea42')).toEqual({ score: 2, label: 'Fair' });
    expect(passwordStrength('violetharbormantle')).toEqual({ score: 3, label: 'Good' });
    expect(passwordStrength('violet harbor mantle cedar')).toEqual({ score: 4, label: 'Strong' });
    expect(passwordStrength(password)).toEqual({ score: 4, label: 'Strong' });
  });

  test('blocking rules count characters for the minimum and bytes for the maximum', () => {
    expect(newPasswordProblem('', '')).toBe('Use at least 8 characters.');
    expect(newPasswordProblem('seven77', 'seven77')).toBe('Use at least 8 characters.');
    expect(newPasswordProblem('eight888', 'eight888')).toBeNull();
    expect(newPasswordProblem('aaaaaaaa', 'aaaaaaaa')).toBeNull(); // the guide never blocks
    expect(newPasswordProblem(password, other)).toBe('The passwords don’t match.');
    for (const ok of ['x'.repeat(72), 'é'.repeat(36), '€'.repeat(24)]) expect(newPasswordProblem(ok, ok)).toBeNull();
    for (const long of ['x'.repeat(73), 'é'.repeat(37), '€'.repeat(25)]) expect(newPasswordProblem(long, long)).toBe(tooLong);
  });

  test('a very long paste is handled quickly', () => {
    for (const value of ['13'.repeat(2500), 'a'.repeat(5000), 'aB3$x'.repeat(1000), '9'.repeat(5000)]) {
      const started = performance.now();
      passwordStrength(value);
      expect(newPasswordProblem(value, value)).toBe(tooLong);
      expect(performance.now() - started).toBeLessThan(200);
    }
  });
});

test('login links to the forgot password page', async ({ page }) => {
  await page.goto('/login');
  const forgot = page.getByRole('link', { name: 'Forgot password?' });
  await expect(forgot).toHaveAttribute('href', '/forgot-password');
  await page.getByRole('button', { name: 'New to Journey? Sign up' }).click();
  await expect(forgot).toHaveCount(0);
  await page.getByRole('button', { name: 'Already have an account? Log in' }).click();
  await forgot.click();
  await expect(page).toHaveURL(/\/forgot-password$/);
  await expect(heading(page)).toHaveText('Forgot your password?');
});

for (const [name, reply] of [['a sent email', undefined], ['the per-account email limit', { status: 429, code: 'over_email_send_rate_limit' }]] as const) {
  test(`forgot password shows one neutral, focused message for ${name}`, async ({ page }) => {
    const auth = await mockAuth(page, { recover: reply ? [reply] : [] });
    await page.goto('/forgot-password');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await expect(page.locator('article form')).toHaveAttribute('method', 'post');
    await page.getByLabel('Email', { exact: true }).fill('reset@example.test');
    await page.getByRole('button', { name: 'Send reset link' }).click();
    const notice = page.locator('article').getByRole('status');
    await expect(notice).toHaveText('If this email has an account, a reset link is on its way. It can take a few minutes, so check your spam folder too.');
    await expect(notice).toBeFocused();
    await expect(alert(page)).toHaveCount(0);
    expect(auth.steps()).toEqual(['POST recover']);
    expect(auth.calls[0].body).toMatchObject({ email: 'reset@example.test' });
    expect(await storedSessions(page)).toEqual([]);
    await page.getByRole('button', { name: 'Send it again or use another email' }).click();
    await expect(page.getByLabel('Email', { exact: true })).toHaveValue('reset@example.test');
  });
}

test('forgot password shows an alert for other failures and can be retried', async ({ page }) => {
  const auth = await mockAuth(page, { recover: [{ status: 429, code: 'over_request_rate_limit' }, { status: 500 }, 'lost'] });
  await page.goto('/forgot-password');
  await page.getByLabel('Email', { exact: true }).fill('reset@example.test');
  const send = page.getByRole('button', { name: 'Send reset link' });
  for (const [index, text] of ['Too many attempts', 'We couldn’t send the link', 'We couldn’t send the link'].entries()) {
    await send.click();
    // The same message can repeat, so wait for this attempt's request first.
    await expect.poll(() => auth.of('recover').length).toBe(index + 1);
    await expect(alert(page)).toContainText(text);
    await expect(send).toBeEnabled();
    await expect(page.locator('article').getByRole('status')).toHaveCount(0);
  }
  await send.click();
  await expect(page.locator('article').getByRole('status')).toBeVisible();
  expect(auth.of('recover')).toHaveLength(4);
});

test('opening the reset link uses nothing; saving changes the password without signing this browser in', async ({ page }) => {
  const auth = await mockAuth(page);
  const sent = watchSentUrls(page);
  await page.goto(link);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
  await expect(page.locator('article form')).toHaveAttribute('method', 'post');
  await expect(heading(page)).toHaveText('Choose a new password');
  await expect(save(page)).toBeEnabled();
  await page.waitForLoadState('networkidle');
  expect(auth.calls).toEqual([]);

  await enter(page, password);
  await expect(heading(page)).toHaveText('Your password is changed');
  await expect(heading(page)).toBeFocused();
  await expect(page.getByText('We signed you out on your other devices.')).toBeVisible();
  await expect(page.locator('article').getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login');
  expect(auth.steps()).toEqual(['POST verify', 'PUT user', 'POST logout']);
  expect(auth.calls[0].body).toMatchObject({ type: 'recovery', token_hash: token });
  expect(auth.calls[1].body).toMatchObject({ password });
  expect(auth.calls[1].authorization).toBe(`Bearer ${accessToken}`);
  expect(auth.calls[2].authorization).toBe(`Bearer ${accessToken}`);
  expect(auth.calls[2].scope).toBe('global');
  await expect(page).toHaveURL(/\/reset-password$/);
  expect(await storedSessions(page)).toEqual([]);
  for (const url of sent) {
    expect(url).not.toContain(token);
    expect(decodeURIComponent(url)).not.toContain(password);
  }
});

test('resetting leaves an existing web session alone', async ({ page, context }) => {
  const auth = await mockAuth(page);
  await page.goto(link);
  await expect(save(page)).toBeEnabled();
  await page.waitForLoadState('networkidle');
  // Set after loading, so only the reset itself could change it.
  await context.addCookies([{ name: 'sb-127-auth-token', value: 'synthetic-existing', url: 'http://localhost:3200' }]);
  await enter(page, password);
  await expect(heading(page)).toHaveText('Your password is changed');
  expect(auth.of('logout').map(call => call.authorization)).toEqual([`Bearer ${accessToken}`]);
  expect((await context.cookies()).filter(cookie => cookie.name.startsWith('sb-')).map(cookie => [cookie.name, cookie.value])).toEqual([['sb-127-auth-token', 'synthetic-existing']]);
});

test('a query token, missing token or malformed fragment cannot be used', async ({ page }) => {
  const auth = await mockAuth(page);
  for (const suffix of [`?token_hash=${token}`, '', '#', '#token_hash=', '#token_hash=%3Cscript%3E', `#token_hash=${token}&next=/x`, `#token_hash=${'a'.repeat(201)}`, `#other=${token}`]) {
    await page.goto('about:blank');
    await page.goto(`/reset-password${suffix}`);
    await expectInvalid(page);
  }
  expect(auth.calls).toEqual([]);
});

test('an expired or used token shows the unusable-link view', async ({ page }) => {
  const auth = await mockAuth(page, { verify: [{ status: 403, code: 'otp_expired' }] });
  await page.goto(link);
  await enter(page, password);
  await expectInvalid(page);
  await expect(heading(page)).toBeFocused();
  expect(auth.steps()).toEqual(['POST verify']);
});

for (const [code, message] of [['same_password', differ], ['weak_password', 'Choose a stronger password.']] as const) {
  test(`${code} can be corrected without using the token again`, async ({ page }) => {
    const auth = await mockAuth(page, { user: [{ code }] });
    await page.goto(link);
    await enter(page, password);
    await expect(alert(page)).toHaveText(message);
    await expect(heading(page)).toHaveText('Choose a new password');
    await expect(page).toHaveURL(/\/reset-password$/);
    expect(auth.of('logout')).toHaveLength(0);
    await enter(page, other);
    await expect(heading(page)).toHaveText('Your password is changed');
    expect(auth.steps()).toEqual(['POST verify', 'PUT user', 'PUT user', 'POST logout']);
  });
}

test('a failed logout still reports the password as changed', async ({ page }) => {
  await mockAuth(page, { logout: [{ status: 500 }] });
  await page.goto(link);
  await enter(page, password);
  await expect(heading(page)).toHaveText('Your password is changed');
  await expect(page.getByText('Your new password works, but we couldn’t sign you out on your other devices.')).toBeVisible();
  await expect(page.getByText('We signed you out on your other devices.')).toHaveCount(0);
});

test('a lost reply followed by same_password for the same password counts as changed', async ({ page }) => {
  const auth = await mockAuth(page, { user: ['lost', { code: 'same_password' }] });
  await page.goto(link);
  await enter(page, password);
  await expect(alert(page)).toContainText('We couldn’t change your password');
  await save(page).click();
  await expect(heading(page)).toHaveText('Your password is changed');
  expect(auth.steps()).toEqual(['POST verify', 'PUT user', 'PUT user', 'POST logout']);
  expect(auth.of('logout')[0].scope).toBe('global');
});

test('a lost reply does not excuse same_password for a different password', async ({ page }) => {
  const auth = await mockAuth(page, { user: ['lost', { code: 'same_password' }] });
  await page.goto(link);
  await enter(page, password);
  await expect(alert(page)).toContainText('We couldn’t change your password');
  await enter(page, other);
  await expect(alert(page)).toHaveText(differ);
  await expect(heading(page)).toHaveText('Choose a new password');
  expect(auth.of('logout')).toHaveLength(0);
});

test('session_not_found while saving shows the unusable-link view', async ({ page }) => {
  const auth = await mockAuth(page, { user: [{ status: 403, code: 'session_not_found' }] });
  await page.goto(link);
  await enter(page, password);
  await expectInvalid(page);
  expect(auth.steps()).toEqual(['POST verify', 'PUT user']);
});

test('a newer link opened in the same tab starts again', async ({ page }) => {
  const auth = await mockAuth(page, { verify: [{ status: 403, code: 'otp_expired' }], user: [{ code: 'same_password' }] });
  const open = (value: string) => page.evaluate(hash => { location.hash = hash; }, `token_hash=${value}`);
  await page.goto(link);
  await enter(page, password);
  await expectInvalid(page);

  await open('synthetic-second');
  await expect(heading(page)).toHaveText('Choose a new password');
  await enter(page, password);
  await expect(alert(page)).toHaveText(differ);

  // A newer link while a verified session is held must verify the new token.
  await open('synthetic-third');
  await expect(alert(page)).toHaveCount(0);
  await enter(page, other);
  await expect(heading(page)).toHaveText('Your password is changed');
  expect(auth.of('verify').map(call => call.body?.token_hash)).toEqual([token, 'synthetic-second', 'synthetic-third']);

  await open('synthetic-fourth');
  await expect(heading(page)).toHaveText('Choose a new password');
  await expect(page.getByLabel('New password', { exact: true })).toHaveValue('');
});

test('the skip link keeps the token and the verified session', async ({ page }) => {
  const auth = await mockAuth(page, { user: [{ code: 'weak_password' }] });
  const skip = async () => {
    await page.getByRole('link', { name: 'Skip to content' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/reset-password#main/);
    await expect(heading(page)).toHaveText('Choose a new password');
  };
  await page.goto(link);
  await expect(save(page)).toBeEnabled();
  await skip();
  expect(auth.calls).toEqual([]);
  await enter(page, password);
  await expect(alert(page)).toHaveText('Choose a stronger password.');
  expect(auth.of('verify')[0].body).toMatchObject({ token_hash: token });

  await skip();
  await expect(alert(page)).toHaveText('Choose a stronger password.');
  await enter(page, other);
  await expect(heading(page)).toHaveText('Your password is changed');
  expect(auth.steps()).toEqual(['POST verify', 'PUT user', 'PUT user', 'POST logout']);
});

test('mismatched, short or over-long passwords send nothing',async ({ page }) => {
  const auth = await mockAuth(page);
  await page.goto(link);
  await enter(page, password, other);
  await expect(alert(page)).toHaveText('The passwords don’t match.');
  for (const long of ['x'.repeat(73), 'é'.repeat(37)]) {
    await enter(page, password, other);
    await enter(page, long);
    await expect(alert(page)).toHaveText(tooLong);
  }
  await enter(page, 'seven77');
  expect(await page.getByLabel('New password', { exact: true }).evaluate((input: HTMLInputElement) => input.validity.tooShort)).toBe(true);
  await page.waitForLoadState('networkidle');
  expect(auth.calls).toEqual([]);
  await expect(page).toHaveURL(new RegExp(`#token_hash=${token}$`));
});

test('the strength guide and one Show/Hide toggle cover both fields', async ({ page }) => {
  await page.goto(link);
  const first = page.getByLabel('New password', { exact: true });
  const second = page.getByLabel('Confirm password', { exact: true });
  await expect(first).toHaveAccessibleDescription('At least 8 characters');
  for (const [value, label] of [['Password123', 'Weak'], ['violetsea42', 'Fair'], ['violetharbormantle', 'Good'], [password, 'Strong']]) {
    await first.fill(value);
    await expect(first).toHaveAccessibleDescription(`Password strength: ${label}`);
  }
  await second.fill(other);
  await expect(second).toHaveAccessibleDescription('Passwords don’t match yet');
  // The ring around the focused field is green only once the passwords match.
  await expect(second).not.toHaveCSS('outline-color', 'rgb(95, 212, 138)');
  await second.fill(password);
  await expect(second).toHaveAccessibleDescription('✓ Passwords match');
  await expect(second).toBeFocused();
  for (const edge of ['outline-color', 'border-top-color']) await expect(second).toHaveCSS(edge, 'rgb(95, 212, 138)');
  // An eye icon, not words.
  await expect(page.getByRole('button', { name: 'Show passwords' }).locator('svg')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show passwords' })).toHaveText('');
  await page.getByRole('button', { name: 'Show passwords' }).click();
  for (const field of [first, second]) await expect(field).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide passwords' }).click();
  for (const field of [first, second]) await expect(field).toHaveAttribute('type', 'password');
});

test('sign-up needs a matching confirmation and never puts the password in a URL', async ({ page }) => {
  const auth = await mockAuth(page);
  const sent = watchSentUrls(page);
  await page.goto('/login');
  await page.getByRole('button', { name: 'New to Journey? Sign up' }).click();
  await expect(page.locator('form')).toHaveAttribute('method', 'post');
  await page.getByLabel('Display name', { exact: true }).fill('Test Traveler');
  await page.getByLabel('Email', { exact: true }).fill('reset@example.test');
  await page.getByLabel('Password', { exact: true }).fill(password);
  const confirmation = page.getByLabel('Confirm password', { exact: true });
  const submit = page.getByRole('button', { name: 'Sign up', exact: true });
  await submit.click(); // empty confirmation
  await confirmation.fill(other);
  await submit.click();
  await expect(page.locator('form').getByRole('alert')).toHaveText('The passwords don’t match.');
  expect(auth.calls).toEqual([]);
  await confirmation.fill(password);
  await submit.click();
  await expect(page.locator('form').getByRole('status')).toContainText('Check your email');
  expect(auth.steps()).toEqual(['POST signup']);
  expect(auth.calls[0].body).toMatchObject({ email: 'reset@example.test', password });
  await expect(page).toHaveURL(/\/login$/);
  for (const url of sent) expect(decodeURIComponent(url)).not.toContain(password);
});

test('before the page is ready no form can put a password in the URL', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    const sent = watchSentUrls(page);
    await page.goto(link);
    await expect(save(page)).toBeDisabled();
    await expect(page.locator('article form')).toHaveAttribute('method', 'post');
    // Nothing typed before the page is ready can be lost or sent: both fields wait too.
    for (const name of ['New password', 'Confirm password']) await expect(page.getByLabel(name, { exact: true })).toBeDisabled();
    await page.goto('/login');
    await expect(page.getByLabel('Password', { exact: true })).toBeEnabled();
    await expect(page.locator('form')).toHaveAttribute('method', 'post');
    await page.getByLabel('Email', { exact: true }).fill('reset@example.test');
    await page.getByLabel('Password', { exact: true }).fill(password);
    const posted = page.waitForRequest(request => request.method() === 'POST' && request.isNavigationRequest());
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await posted;
    await page.waitForLoadState();
    expect(page.url()).not.toContain('password=');
    for (const url of sent) expect(decodeURIComponent(url)).not.toContain(password);
  } finally { await context.close(); }
});
