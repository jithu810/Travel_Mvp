import { expect, test, type Page } from '@playwright/test';

const link = '/confirm-email?token_hash=pkce_synthetic-token';
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };

async function mockVerify(page: Page, reply: { status: number; json: object }) {
  const bodies: Record<string, unknown>[] = [];
  await page.route('**/auth/v1/verify**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ ...reply, headers: cors });
  });
  return bodies;
}

const session = { access_token: 'synthetic.access.token', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, user: { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', email: 'new@example.test' } };

async function mockLogout(page: Page) {
  const scopes: (string | null)[] = [];
  await page.route('**/auth/v1/logout**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    scopes.push(new URL(route.request().url()).searchParams.get('scope'));
    return route.fulfill({ status: 204, headers: cors });
  });
  return scopes;
}

test('opening the link uses nothing; only the button confirms, without signing this browser in', async ({ page, context }) => {
  const scopes = await mockLogout(page);
  const bodies = await mockVerify(page, { status: 200, json: session });
  await page.goto(link);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
  await page.waitForLoadState('networkidle');
  expect(bodies).toHaveLength(0);
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await expect(page).toHaveURL(/\/email-confirmed$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your email is confirmed');
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ type: 'email', token_hash: 'pkce_synthetic-token' });
  await expect.poll(() => scopes).toEqual(['local']);
  await expect(page.locator('article').getByRole('link', { name: 'Log in here' })).toHaveAttribute('href', '/login');
  expect((await context.cookies()).filter(cookie => cookie.name.startsWith('sb-'))).toHaveLength(0);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('sb-')))).toHaveLength(0);
});

test('confirming leaves an existing web session alone', async ({ page, context }) => {
  await mockLogout(page);
  await mockVerify(page, { status: 200, json: session });
  await page.goto(link);
  // Set after loading, so only the confirmation itself could change it.
  await context.addCookies([{ name: 'sb-127-auth-token', value: 'synthetic-existing', url: 'http://localhost:3200' }]);
  await page.route('**/email-confirmed**', route => route.abort());
  await Promise.all([
    page.waitForRequest('**/email-confirmed**'),
    page.getByRole('button', { name: 'Confirm my email' }).click(),
  ]);
  expect((await context.cookies()).find(cookie => cookie.name === 'sb-127-auth-token')?.value).toBe('synthetic-existing');
});

test('a lost reply can be retried and then points to sign-in', async ({ page }) => {
  let calls = 0;
  await page.route('**/auth/v1/verify**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return ++calls === 1 ? route.abort() : route.fulfill({ status: 403, headers: cors, json: { code: 403, error_code: 'otp_expired', msg: 'synthetic' } });
  });
  await page.goto(link);
  const button = page.getByRole('button', { name: 'Confirm my email' });
  await button.click();
  await expect(page.locator('article').getByRole('alert')).toContainText('may already be confirmed');
  await button.click();
  await expect(page.getByText('Your email may already be confirmed')).toBeVisible();
});

test('a used or expired token shows the used-link page', async ({ page }) => {
  await mockVerify(page, { status: 403, json: { code: 403, error_code: 'otp_expired', msg: 'synthetic' } });
  await page.goto(link);
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This link has already been used or has expired');
});

test('any other failure stays on the page and can be retried', async ({ page }) => {
  await mockVerify(page, { status: 429, json: { code: 429, error_code: 'over_request_rate_limit', msg: 'synthetic' } });
  await page.goto(link);
  const button = page.getByRole('button', { name: 'Confirm my email' });
  await button.click();
  await expect(page.locator('article').getByRole('alert')).toContainText('try again');
  await expect(button).toBeEnabled();
});

test('a missing or malformed token offers no button', async ({ page }) => {
  for (const query of ['', '?token_hash=', '?token_hash=%3Cscript%3E']) {
    await page.goto(`/confirm-email${query}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('This link is incomplete');
    await expect(page.getByRole('button', { name: 'Confirm my email' })).toHaveCount(0);
  }
});
