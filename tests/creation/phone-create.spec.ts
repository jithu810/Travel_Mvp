import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import sharp from 'sharp';
import { validateJourney, type EditorStop, type JourneyInput } from '../../src/lib/journey/editor';
import { destinationName, destinationSlug, durationIssue, fillDestination, isNearStop, publicationIssue, releaseDestination, suggestedTitle } from '../../src/lib/journey/create-destination';
import { guideLine, nextAutomaticTitle, partyFrame } from '../../src/lib/journey/create-guide';
import { selectEditorDestination } from '../fixtures/editor-destination';

// All people, places and coordinates here are synthetic.
const owner = '10000000-0000-0000-0000-000000000001';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: owner, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.test-signature`;
const headers = { Authorization: `Bearer ${token}` };
const api = 'http://127.0.0.1:54329/rest/v1';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB9sAAAAASUVORK5CYII=', 'base64');
const photo = { name: 'synthetic.png', mimeType: 'image/png', buffer: png };

async function authenticate(context: BrowserContext) {
  const user = { id: owner, aud: 'authenticated', role: 'authenticated', email: 'creator@example.com', app_metadata: { provider: 'email' }, user_metadata: { display_name: 'Test Creator' } };
  await context.addCookies([{ name: 'sb-127-auth-token', value: `base64-${encode({ access_token: token, refresh_token: 'test-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer', user })}`, domain: 'localhost', path: '/' }]);
}

const stop = (sequence: number, name: string, latitude: number | null = null, longitude: number | null = null, extra: Partial<EditorStop> = {}): EditorStop =>
  ({ id: crypto.randomUUID(), sequence, name, description: '', latitude, longitude, mapbox_place_id: null, photo_path: null, rating: null, day_number: null, ...extra });
const journey = (extra: Partial<JourneyInput> = {}): JourneyInput =>
  ({ id: crypto.randomUUID(), title: 'Journey 1', description: '', destination_slug: null, destination_name: null, destination_latitude: null, destination_longitude: null, traveler_type: 'solo', duration_days: 1, cover_image_path: null, status: 'draft', updated_at: null, stops: [], ...extra });
const withDestination = (name: string, latitude: number, longitude: number) => ({ destination_name: name, destination_slug: destinationSlug(name), destination_latitude: latitude, destination_longitude: longitude });

// ---------------------------------------------------------------- server validation and pure helpers

test.describe('draft validation and create helpers', () => {
  test('a draft may have no destination, but partial, empty or published ones are rejected', () => {
    expect(validateJourney(journey())).toBeNull();
    const absent = { ...journey() } as Partial<JourneyInput>;
    delete absent.destination_name; delete absent.destination_latitude; delete absent.destination_longitude;
    expect(validateJourney(absent)).toBeNull();
    const rejected: Partial<JourneyInput>[] = [
      { destination_slug: '' },
      { destination_slug: undefined },
      { destination_slug: 'nowhere' },
      { destination_name: 'Somewhere' },
      { destination_latitude: 10 },
      { destination_longitude: 76 },
      { destination_latitude: 10, destination_longitude: 76 },
      { destination_name: '', destination_slug: null },
      { destination_name: 'Somewhere', destination_latitude: 10, destination_longitude: 76 },
    ];
    for (const patch of rejected) expect(validateJourney(journey(patch)), JSON.stringify(patch)).toBe('Search and select a destination.');
    expect(validateJourney(journey({ status: 'published', stops: [stop(1, 'A', 10, 76)] }))).toBe('Search and select a destination.');
    expect(validateJourney(journey({ status: 'published', stops: [stop(1, 'A', 10, 76)], ...withDestination('A', 10, 76) }))).toBeNull();
  });

  test('destination, title, readiness and guide tables', () => {
    for (const [name, slug] of [['Cliff Walk', 'cliff-walk'], ['  Café — Déjà vu!  ', 'cafe-de-ja-vu'], ['കടൽ', 'destination'], ['---', 'destination'], [`${'a'.repeat(199)} b`, 'a'.repeat(199)]]) expect(destinationSlug(name)).toBe(slug);
    expect(suggestedTitle('x'.repeat(300))).toHaveLength(200);
    expect(destinationName(journey({ destination_slug: 'varkala', destination_name: undefined }))).toBe('Varkala');

    const located = journey({ stops: [stop(1, 'No pin'), stop(2, '   ', 1, 1), stop(3, ' Beach ', 10, 76)] });
    expect(fillDestination(located)).toMatchObject({ title: 'Beach journey', ...withDestination('Beach', 10, 76) });
    expect(fillDestination({ ...located, title: 'My own title' }).title).toBe('My own title');
    expect(fillDestination({ ...located, ...withDestination('Chosen', 1, 2) }).destination_name).toBe('Chosen');
    expect(fillDestination(journey({ stops: [stop(1, 'No pin')] })).destination_slug).toBeNull();

    // A destination that is no stop's point is the user's choice and stays.
    const a = stop(1, 'A', 10, 76), b = stop(2, 'B', 11, 77);
    const chosen = journey({ ...withDestination('Chosen', 1, 2), stops: [a, b] });
    expect(releaseDestination(chosen, { ...chosen, stops: [b] })).toMatchObject(withDestination('Chosen', 1, 2));
    // Taken from stop A: removing or moving A drops its name and point.
    const fromA = journey({ title: 'A journey', ...withDestination('A', 10, 76), stops: [a, b] });
    expect(releaseDestination(fromA, { ...fromA, stops: [b] })).toMatchObject({ title: 'B journey', ...withDestination('B', 11, 77) });
    expect(releaseDestination(fromA, { ...fromA, stops: [{ ...a, latitude: 12, longitude: 78 }, b] })).toMatchObject(withDestination('A', 12, 78));
    expect(releaseDestination(fromA, { ...fromA, stops: [] })).toMatchObject({ title: 'New journey', destination_slug: null, destination_name: null, destination_latitude: null, destination_longitude: null });
    expect(releaseDestination(fromA, { ...fromA, stops: [b, a] })).toMatchObject(withDestination('A', 10, 76));
    // A saved name goes with its stop, even one taken from the stop before it was renamed.
    const renamed = { ...fromA, ...withDestination('Home', 10, 76), title: 'My title' };
    const released = releaseDestination(renamed, { ...renamed, stops: [b] });
    expect(released).toMatchObject({ title: 'My title', ...withDestination('B', 11, 77) });
    expect(JSON.stringify(released)).not.toMatch(/Home|home/);
    // A name typed in this visit stays and only the point moves.
    expect(releaseDestination(renamed, { ...renamed, stops: [b] }, { name: 'Home' })).toMatchObject({ destination_name: 'Home', destination_latitude: 11, destination_longitude: 77 });
    expect(releaseDestination(renamed, { ...renamed, stops: [] }, { name: 'Home' })).toMatchObject({ destination_name: null, destination_latitude: null });
    // A picked point and a catalogue destination stay.
    expect(releaseDestination(renamed, { ...renamed, stops: [b] }, { point: { latitude: 10, longitude: 76 } })).toMatchObject(withDestination('Home', 10, 76));
    const town = journey({ destination_slug: 'varkala', destination_name: 'Varkala', destination_latitude: 8.74, destination_longitude: 76.72, stops: [stop(1, 'Cliff', 8.74, 76.72)] });
    expect(releaseDestination(town, { ...town, stops: [] })).toMatchObject({ destination_name: 'Varkala', destination_latitude: 8.74 });

    expect(isNearStop(stop(1, 'a', 10, 76), stop(2, 'b', 10.0002, 76))).toBe(true); // about 22 m
    expect(isNearStop(stop(1, 'a', 10, 76), stop(2, 'b', 10.00025, 76))).toBe(false); // about 28 m
    expect(isNearStop(stop(1, 'a'), stop(2, 'b'))).toBe(false);

    const late = journey({ duration_days: 2, stops: [stop(1, 'A', 10, 76, { day_number: 3 })] });
    expect(durationIssue(late)).toBe('Stop 1 is on Day 3. Keep the duration at least 3 days, or change that stop’s day.');
    expect(durationIssue({ ...late, duration_days: 3 })).toBeNull();
    expect(publicationIssue(journey())).toBe('Add at least one stop before publishing.');
    expect(publicationIssue(journey({ stops: [stop(1, ' ')] }))).toBe('Name stop 1 before publishing.');
    expect(publicationIssue(journey({ stops: [stop(1, 'A', 10, 76), stop(2, 'B')] }))).toBe('Add a location to stop 2 (B) before publishing.');
    expect(publicationIssue(fillDestination(journey({ stops: [stop(1, 'A', 10, 76)] })))).toBeNull();

    for (const [titles, next] of [[null, 'New journey'], [[], 'Journey 1'], [['Journey 1', 'Journey 3'], 'Journey 2'], [['journey 1', 'Journey 01'], 'Journey 1']] as const) expect(nextAutomaticTitle(titles)).toBe(next);
    for (const [traveler, days, saving, line] of [['', '1', false, 'Who’s coming with you?'], ['solo', '1', false, 'How many days?'], ['solo', '4', false, '4 days, sounds great!'], ['solo', '366', false, 'How many days?'], ['solo', '', false, 'How many days?'], ['', '1', true, 'Let’s go!']] as const) expect(guideLine({ traveler, days, saving })).toBe(line);
    for (const [traveler, turning, row] of [['', false, 0], ['solo', false, 1], ['family', false, 4], ['', true, 5], ['solo', true, 5], ['family', true, 8]] as const) expect(partyFrame({ traveler, days: '1', saving: false }, turning).row).toBe(row);
  });


});

// ---------------------------------------------------------------- browser flows

type Log = { saves: JourneyInput[]; images: string[]; mapbox: URL[]; errors: string[] };

/** No live Mapbox: every request is answered here and recorded. */
async function prepare(page: Page, context: BrowserContext): Promise<Log> {
  const log: Log = { saves: [], images: [], mapbox: [], errors: [] };
  await authenticate(context);
  page.on('pageerror', error => log.errors.push(error.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.hostname.endsWith('mapbox.com')) log.mapbox.push(url);
    if (request.method() !== 'POST') return;
    if (url.pathname === '/api/journeys') log.saves.push(request.postDataJSON());
    else if (/^\/api\/journeys\/[^/]+\/images$/.test(url.pathname)) log.images.push(url.pathname);
  });
  await page.route('https://events.mapbox.com/**', route => route.fulfill({ status: 204 }));
  await page.route('https://api.mapbox.com/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes('/search/geocode/')) return route.fulfill({ json: { features: [] } });
    if (/^\/styles\/v1\/mapbox\/[^/]+$/.test(path)) return route.fulfill({ json: { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#17364f' } }] } });
    return route.fulfill({ status: 204 });
  });
  return log;
}

async function seed(request: APIRequestContext, extra: Partial<JourneyInput> = {}) {
  const payload = journey({ title: `Seed ${crypto.randomUUID().slice(0, 8)}`, ...extra });
  const response = await request.post(`${api}/rpc/save_journey`, { headers, data: { payload } });
  expect(response.ok()).toBe(true);
  return { ...payload, updated_at: (await response.json()).updated_at as string };
}
const stored = async (request: APIRequestContext, id: string) => (await (await request.get(`${api}/journeys?id=eq.${id}`, { headers })).json())[0] as JourneyInput | undefined;
const ownRows = async (request: APIRequestContext) => (await (await request.get(`${api}/journeys?user_id=eq.${owner}`, { headers })).json()) as JourneyInput[];

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const alertText = (page: Page, text: string | RegExp) => page.getByRole('alert').filter({ hasText: text });
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
const sheet = (page: Page, name: 'Add stop' | 'Edit stop') => page.getByRole('dialog', { name, exact: true });
const pinDialog = (page: Page) => page.getByRole('dialog', { name: 'Choose stop location' });

async function place(page: Page, latitude: number, longitude: number, name?: string) {
  await page.getByRole('button', { name: /^(Pick on map|Adjust pin)$/ }).click();
  const dialog = pinDialog(page);
  if (name) await dialog.getByLabel('Stop name').fill(name);
  await dialog.getByLabel('Pin latitude').fill(String(latitude));
  await dialog.getByLabel('Pin longitude').fill(String(longitude));
  await dialog.getByRole('button', { name: 'Save stop location' }).click();
  await expect(dialog).toHaveCount(0);
}
async function openNewStop(page: Page) {
  await page.getByRole('button', { name: /^(\+ Add your first stop|Add stop)$/ }).click();
  await expect(sheet(page, 'Add stop')).toBeVisible();
}
async function addStop(page: Page, name: string, pin?: [number, number]) {
  await openNewStop(page);
  await page.getByLabel('Stop name · required').fill(name);
  if (pin) await place(page, ...pin);
  await button(page, 'Save stop').click();
  await expect(sheet(page, 'Add stop')).toHaveCount(0);
}
const card = (page: Page) => page.getByTestId('phone-editor-card');
const publishSwipe = (page: Page) => page.getByRole('button', { name: /Swipe to (re)?publish journey/ });

/** Names of the unsaved copies this tab holds. */
const copies = (page: Page) => page.evaluate(() => Object.keys(sessionStorage).filter(name => name.startsWith('journey-unsaved:')));
async function renameInSettings(page: Page, title: string) {
  await button(page, 'Settings').click();
  const settings = page.getByRole('dialog', { name: 'Edit Journey' });
  await settings.getByLabel('Journey title').fill(title);
  await settings.getByRole('button', { name: 'Close journey settings' }).click();
  await expect(settings).toHaveCount(0);
}

test.describe('phone Create', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) >= 768, 'The app-like Create flow is for phones and upright tablets only.');

  let created: string[] = [];
  test.beforeEach(async ({ request }) => { created = (await ownRows(request)).map(row => row.id); });
  // The fixture is shared by all spec files: remove whatever a test added.
  test.afterEach(async ({ request }) => {
    for (const row of await ownRows(request)) if (!created.includes(row.id)) await request.delete(`${api}/journeys?id=eq.${row.id}`, { headers });
  });

  test('first screen: traveller required, one request, empty destination, automatic title', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    await seed(request, { title: 'Journey 1' });
    await page.goto('/create');
    await button(page, 'Create my journey').click();
    await expect(alertText(page, 'Select a traveler type.')).toBeVisible();
    expect(log.saves).toHaveLength(0);
    await button(page, 'Couple').click();
    await expect(button(page, 'Couple')).toHaveAttribute('aria-pressed', 'true');
    await expect(alertText(page, 'Select a traveler type.')).toHaveCount(0);
    await page.getByRole('spinbutton', { name: 'Duration in days' }).fill('0');
    await button(page, 'Create my journey').click();
    await expect(alertText(page, 'Duration must be')).toBeVisible();
    expect(log.saves).toHaveLength(0);
    await page.getByRole('spinbutton', { name: 'Duration in days' }).fill('2');
    await button(page, 'One more day').click();
    const titles = new Set((await ownRows(request)).filter(row => row.status === 'draft').map(row => row.title));
    let number = 1; while (titles.has(`Journey ${number}`)) number++;
    await button(page, 'Create my journey').dblclick();
    await expect(page).toHaveURL(/\/create\?draft=/);
    await expect(button(page, '+ Add your first stop')).toBeVisible();
    expect(log.saves).toHaveLength(1);
    expect(log.saves[0]).toMatchObject({ title: `Journey ${number}`, traveler_type: 'couple', duration_days: 3, destination_slug: null, destination_name: null, destination_latitude: null, destination_longitude: null, status: 'draft', updated_at: null, stops: [] });
    await expect(page.getByRole('heading', { level: 1, name: `Journey ${number}` })).toBeVisible();
    // Back to the first screen: the new draft is listed and the button works again.
    await page.goBack();
    await expect(page.getByRole('link', { name: `Continue: Journey ${number}`, exact: true })).toBeVisible();
    await expect(button(page, 'Create my journey')).toBeEnabled();
    expect(log.errors).toEqual([]);
  });

  test('first screen: drafts list, one map, no horizontal overflow at 320, 390 and 820', async ({ page, context, request }) => {
    await prepare(page, context);
    const long = await seed(request, { title: `Synthetic ${'longword'.repeat(20)}` });
    const short = await seed(request, { title: 'Synthetic short draft' });
    for (const [width, height] of [[320, 640], [390, 844], [820, 1180]]) {
      await page.setViewportSize({ width, height });
      await page.goto('/create');
      for (const draft of [long, short]) await expect(page.getByRole('link', { name: `Continue: ${draft.title}`, exact: true })).toHaveAttribute('href', `/create?draft=${draft.id}`);
      await expect(page.getByRole('combobox', { name: 'Search for a place' })).toBeHidden();
      await expect(page.getByTestId('phone-create-globe')).toHaveAttribute('data-state', 'ready', { timeout: 20000 });
      await expect(page.locator('.mapboxgl-map')).toHaveCount(1);
      await noOverflow(page);
      await page.screenshot({ path: test.info().outputPath(`create-${width}.png`), fullPage: true });
    }
    await page.getByRole('link', { name: `Continue: ${short.title}`, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: short.title })).toBeVisible();
    // A draft without a destination still opens from the profile.
    await page.goto('/profile/creator_a');
    await page.getByRole('link', { name: 'Drafts', exact: true }).click();
    await expect(page.getByRole('link', { name: `Continue: ${short.title}`, exact: true })).toBeVisible();
  });

  test('server error keeps the choices and retries with the same id; unknown result is explained', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    let mode: 'error' | 'network' | 'ok' = 'error';
    await page.route('**/api/journeys', route => mode === 'error' ? route.fulfill({ status: 503, json: { error: 'Journey could not be saved. Please try again.' } }) : mode === 'network' ? route.abort() : route.continue());
    await page.goto('/create');
    await button(page, 'Family').click();
    await page.getByRole('spinbutton', { name: 'Duration in days' }).fill('4');
    await button(page, 'Create my journey').click();
    await expect(alertText(page, 'Journey could not be saved')).toBeVisible();
    await expect(button(page, 'Family')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('spinbutton', { name: 'Duration in days' })).toHaveValue('4');
    mode = 'network';
    await button(page, 'Create my journey').click();
    await expect(alertText(page, 'We couldn’t confirm that your journey was saved.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Check your drafts' })).toHaveAttribute('href', '#your-drafts');
    await expect(button(page, 'Create my journey')).toBeEnabled();
    mode = 'ok';
    await button(page, 'Create my journey').click();
    await expect(page).toHaveURL(/\/create\?draft=/);
    expect(log.saves).toHaveLength(3);
    expect(new Set(log.saves.map(save => save.id)).size).toBe(1);
    expect((await ownRows(request)).filter(row => !created.includes(row.id))).toHaveLength(1);
  });

  test('a Create retry after a lost response opens the saved draft', async ({ page, context, request }) => {
    await prepare(page, context);
    let first = true;
    await page.route('**/api/journeys', async route => {
      if (!first) return route.continue();
      first = false; await route.fetch(); return route.abort();
    });
    await page.goto('/create');
    await button(page, 'Solo').click();
    await button(page, 'Create my journey').click();
    await expect(alertText(page, 'We couldn’t confirm')).toBeVisible();
    await button(page, 'Create my journey').click();
    await expect(page).toHaveURL(/\/create\?draft=/);
    await expect(button(page, '+ Add your first stop')).toBeVisible();
    expect((await ownRows(request)).filter(row => !created.includes(row.id))).toHaveLength(1);
  });

  test('editor: stops, destination from the first pin, duplicates, order, removal, day and rating', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    const draft = await seed(request, { title: 'Journey 41', duration_days: 3 });
    await page.goto(`/create?draft=${draft.id}`);
    await addStop(page, 'Named moment');
    expect(log.saves.at(-1)).toMatchObject({ title: 'Journey 41', destination_slug: null, stops: [{ name: 'Named moment', latitude: null, longitude: null }] });
    expect(log.saves.at(-1)!.destination_name ?? null).toBeNull();
    await expect(page.locator('.mapboxgl-map')).toHaveCount(0);
    await expect(publishSwipe(page)).toBeDisabled();
    await expect(page.getByText('Add a location to stop 1 (Named moment) before publishing.')).toBeVisible();

    await addStop(page, 'Cliff walk', [10.1, 76.1]);
    expect(log.saves.at(-1)).toMatchObject({ title: 'Cliff walk journey', ...withDestination('Cliff walk', 10.1, 76.1) });
    await expect(page.locator('.mapboxgl-map')).toHaveCount(1);
    await expect(page.getByText('Stop 2 of 2 · Saved privately')).toBeVisible();

    // About 11 m away: warned, and nothing sent until "Add anyway".
    await openNewStop(page);
    await page.getByLabel('Stop name · required').fill('Same corner');
    await place(page, 10.1001, 76.1);
    const before = log.saves.length;
    await button(page, 'Save stop').click();
    await expect(alertText(page, 'Another stop is very close. Add anyway?')).toBeVisible();
    expect(log.saves).toHaveLength(before);
    await button(page, 'Add anyway').click();
    await expect(sheet(page, 'Add stop')).toHaveCount(0);
    expect(log.saves.at(-1)!.stops.map(item => item.name)).toEqual(['Named moment', 'Cliff walk', 'Same corner']);

    // Move and remove are kept on the page until saved.
    await button(page, 'Move stop 3 earlier').click();
    await expect(card(page)).toContainText('2. Same corner');
    await button(page, 'Remove stop 2').click();
    const confirm = page.getByRole('alertdialog', { name: 'Remove this stop?' });
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByText(/Stop 2 of 3/)).toBeVisible();
    await button(page, 'Remove stop 2').click();
    await confirm.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.getByText(/of 2 · Unsaved changes/)).toBeVisible();

    await button(page, 'Previous stop').click();
    await page.getByRole('button', { name: /^Edit stop 1:/ }).click();
    await sheet(page, 'Edit stop').getByText('More', { exact: true }).click();
    await page.getByRole('combobox', { name: 'Day', exact: true }).selectOption('3');
    await page.getByLabel('Rating (optional)').fill('4.5');
    await page.getByRole('textbox', { name: 'Note', exact: true }).fill('Synthetic note');
    await button(page, 'Save stop').click();
    await expect(sheet(page, 'Edit stop')).toHaveCount(0);
    expect(log.saves.at(-1)!.stops[0]).toMatchObject({ name: 'Named moment', description: 'Synthetic note', day_number: 3, rating: 4.5, sequence: 1 });
    expect(log.saves.at(-1)!.stops.map(item => [item.name, item.sequence])).toEqual([['Named moment', 1], ['Cliff walk', 2]]);

    // Shortening the journey below a stop's day explains why and sends nothing.
    await button(page, 'Settings').click();
    const settings = page.getByRole('dialog', { name: 'Edit Journey' });
    await settings.getByLabel('Duration in days').fill('2');
    const sent = log.saves.length;
    await settings.getByRole('button', { name: 'Save Changes' }).click();
    await expect(settings.getByRole('alert')).toContainText('Stop 1 is on Day 3. Keep the duration at least 3 days');
    await settings.getByRole('button', { name: 'Close journey settings' }).click();
    await button(page, 'Save draft').click();
    await expect(alertText(page, 'Keep the duration at least 3 days')).toBeVisible();
    await expect(publishSwipe(page)).toBeDisabled();
    expect(log.saves).toHaveLength(sent);

    for (const save of log.saves) for (const item of save.stops) expect(item.mapbox_place_id).toBeNull();
    for (const url of log.mapbox) expect(url.searchParams.has('permanent')).toBe(false);
    for (const [width, height] of [[320, 568], [390, 664], [820, 1180]]) { await page.setViewportSize({ width, height }); await noOverflow(page); }
    expect(log.errors).toEqual([]);
  });

  test('a searched place is saved with the typed name and the pin, never the Mapbox result', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    await page.route('**/search/geocode/v6/forward?**', route => route.fulfill({ json: { features: [{ id: 'mapbox-synthetic', geometry: { coordinates: [76.7, 10.7] }, properties: { name: 'Mapbox Cafe Name', full_address: 'Mapbox Cafe Name, Nowhere', mapbox_id: 'mapbox-synthetic' } }] } }));
    const draft = await seed(request);
    await page.goto(`/create?draft=${draft.id}`);
    await openNewStop(page);
    await page.getByRole('combobox', { name: 'Search for a place' }).fill('our breakfast spot');
    await page.getByRole('option', { name: 'Mapbox Cafe Name, Nowhere' }).click();
    await expect(pinDialog(page).getByLabel('Stop name')).toHaveValue('our breakfast spot');
    await pinDialog(page).getByLabel('Pin latitude').fill('10.75');
    await pinDialog(page).getByRole('button', { name: 'Save stop location' }).click();
    await button(page, 'Save stop').click();
    await expect(sheet(page, 'Add stop')).toHaveCount(0);
    expect(log.saves.at(-1)!.stops[0]).toMatchObject({ name: 'our breakfast spot', latitude: 10.75, longitude: 76.7, mapbox_place_id: null });
    expect(JSON.stringify(log.saves)).not.toMatch(/Mapbox Cafe Name|mapbox-synthetic/);
    expect(log.mapbox.some(url => url.pathname.includes('/search/geocode/'))).toBe(true);
    for (const url of log.mapbox) expect(url.searchParams.has('permanent')).toBe(false);
  });

  test('a photo saves the stop first and a failed upload keeps name, note and location', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    const draft = await seed(request);
    let fail = true;
    await page.route('**/api/journeys/*/images', route => fail ? route.fulfill({ status: 500, json: { error: 'Photo upload failed. Your draft is saved.' } }) : route.continue());
    await page.goto(`/create?draft=${draft.id}`);
    await openNewStop(page);
    await page.getByLabel('Stop name · required').fill('Photo spot');
    await page.getByRole('textbox', { name: 'Note', exact: true }).fill('Keep this note');
    await place(page, 10.3, 76.3);
    await page.getByLabel('Stop photo (optional)').setInputFiles(photo);
    const editing = sheet(page, 'Edit stop');
    await expect(editing.getByRole('alert')).toContainText('Photo upload failed');
    await expect(editing.getByLabel('Stop name · required')).toHaveValue('Photo spot');
    await expect(editing.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue('Keep this note');
    await expect(editing).toContainText('Location selected · 10.3000, 76.3000');
    expect(log.saves).toHaveLength(2); // Save stop, then the save inside the photo upload.
    expect(log.saves[0].stops[0]).toMatchObject({ name: 'Photo spot', description: 'Keep this note', latitude: 10.3, longitude: 76.3, photo_path: null });
    expect(log.images).toHaveLength(1);
    fail = false;
    await page.getByLabel('Stop photo (optional)').setInputFiles(photo);
    await expect(editing.getByRole('status').filter({ hasText: 'Photo uploaded and draft saved.' })).toBeVisible();
    expect(log.saves.at(-1)!.stops).toHaveLength(1);
    expect(log.saves.at(-1)!.stops[0].photo_path).toBeTruthy();
    await editing.getByRole('button', { name: 'Close stop editor' }).click();
    await expect(editing).toHaveCount(0); // No discard question: everything is saved.
    await page.reload();
    await expect(card(page)).toContainText('1. Photo spot');
    // The card picture itself is not checked: the fixture serves http URLs, which the image optimizer refuses.
    await page.getByRole('button', { name: 'Edit stop 1: Photo spot' }).click();
    await expect(sheet(page, 'Edit stop').getByRole('button', { name: 'Remove photo' })).toBeVisible();
    // A long form must not squeeze the footer: the whole Save button and its hint stay on screen.
    for (const [width, height] of [[393, 697], [390, 664], [320, 568]]) {
      await page.setViewportSize({ width, height });
      await expect(button(page, 'Save stop')).toBeInViewport({ ratio: 1 });
      await expect(editing.getByText('Saves this stop and all current journey changes privately.')).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: test.info().outputPath(`stop-sheet-${width}x${height}.png`) });
    }
  });

  test('privacy: a moved or removed stop leaves no old point in the destination; a chosen one stays', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    const draft = await seed(request, { title: 'Journey 42' });
    await page.goto(`/create?draft=${draft.id}`);
    await addStop(page, 'First point', [10.1111, 76.1111]);
    await addStop(page, 'Second point', [10.2222, 76.2222]);
    expect(log.saves.at(-1)).toMatchObject(withDestination('First point', 10.1111, 76.1111));

    await button(page, 'Previous stop').click();
    await page.getByRole('button', { name: 'Edit stop 1: First point' }).click();
    await place(page, 10.5555, 76.5555);
    await button(page, 'Save stop').click();
    await expect(sheet(page, 'Edit stop')).toHaveCount(0);
    expect(log.saves.at(-1)).toMatchObject(withDestination('First point', 10.5555, 76.5555));
    expect(JSON.stringify(log.saves.at(-1))).not.toMatch(/10\.1111|76\.1111/);

    await button(page, 'Remove stop 1').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove', exact: true }).click();
    await button(page, 'Save draft').click();
    await expect(page.getByText(/Saved privately/)).toBeVisible();
    expect(log.saves.at(-1)).toMatchObject({ title: 'Second point journey', ...withDestination('Second point', 10.2222, 76.2222) });
    expect(JSON.stringify(log.saves.at(-1))).not.toMatch(/First point|10\.5555|76\.5555/);

    await button(page, 'Settings').click();
    await selectEditorDestination(page, 'varkala');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByRole('dialog', { name: 'Edit Journey' })).toHaveCount(0);
    expect(log.saves.at(-1)).toMatchObject({ destination_name: 'Varkala', destination_slug: 'varkala' });
    await button(page, 'Remove stop 1').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove', exact: true }).click();
    await button(page, 'Save draft').click();
    await expect(button(page, '+ Add your first stop')).toBeVisible();
    await expect.poll(() => log.saves.at(-1)!.stops.length).toBe(0);
    expect(log.saves.at(-1)).toMatchObject({ destination_name: 'Varkala', destination_slug: 'varkala' });
  });

  // The website builder, inside the phone project at an upright tablet's sideways size.
  async function openWide(page: Page, request: APIRequestContext, destination: string, first: string) {
    const draft = await seed(request, { title: `${destination} journey`, ...withDestination(destination, 10.1111, 76.1111), stops: [stop(1, first, 10.1111, 76.1111), stop(2, 'Public point', 10.2222, 76.2222)] });
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.goto(`/create?draft=${draft.id}`);
    await expect(page.getByTestId('editor-stop')).toHaveCount(2);
    return draft;
  }

  for (const action of ['Save Draft', 'Publish Journey']) {
    test(`privacy, wide view: removing the destination's stop leaves no name or point (${action})`, async ({ page, context, request }) => {
      const log = await prepare(page, context);
      const draft = await openWide(page, request, 'Private point', 'Private point');
      await button(page, 'Remove Private point').click();
      await button(page, action).click();
      await expect.poll(() => log.saves.length).toBe(1);
      expect(log.saves[0]).toMatchObject({ title: 'Public point journey', ...withDestination('Public point', 10.2222, 76.2222) });
      expect(JSON.stringify(log.saves[0])).not.toMatch(/Private point|private-point|10\.1111|76\.1111/);
      await expect.poll(async () => (await stored(request, draft.id))!.destination_name).toBe('Public point');
    });
  }

  test('privacy, wide view: moving the destination’s stop drops the old point', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    await openWide(page, request, 'Private point', 'Private point');
    await page.getByTestId('editor-stop').first().getByRole('button', { name: 'Edit location / Pick on map' }).click();
    await pinDialog(page).getByLabel('Pin latitude').fill('10.5555');
    await pinDialog(page).getByLabel('Pin longitude').fill('76.5555');
    await pinDialog(page).getByRole('button', { name: 'Save stop location' }).click();
    await button(page, 'Save Draft').click();
    await expect.poll(() => log.saves.length).toBe(1);
    expect(log.saves[0]).toMatchObject(withDestination('Private point', 10.5555, 76.5555));
    expect(JSON.stringify(log.saves[0])).not.toMatch(/10\.1111|76\.1111/);
  });

  test('privacy, wide view: a name the stop no longer has does not survive its removal', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    await openWide(page, request, 'Old home', 'Cafe');
    await button(page, 'Remove Cafe').click();
    await button(page, 'Save Draft').click();
    await expect.poll(() => log.saves.length).toBe(1);
    expect(log.saves[0]).toMatchObject(withDestination('Public point', 10.2222, 76.2222));
    expect(JSON.stringify(log.saves[0])).not.toMatch(/Old home|old-home|10\.1111|76\.1111/);
  });

  test('privacy: a place name typed at publish stays, and only its point moves', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    const draft = await seed(request, { title: 'Journey 44', stops: [stop(1, 'Private point', 10.1111, 76.1111), stop(2, 'Public point', 10.2222, 76.2222)] });
    let fail = true;
    await page.route('**/api/journeys', route => fail ? route.fulfill({ status: 503, json: { error: 'Journey could not be saved.' } }) : route.continue());
    await page.goto(`/create?draft=${draft.id}`);
    await publishSwipe(page).click();
    await page.getByLabel('Public journey place').fill('Synthetic Coast');
    await button(page, 'Publish').click();
    await expect(alertText(page, 'Journey could not be saved')).toBeVisible();
    fail = false;
    await button(page, 'Remove stop 1').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove', exact: true }).click();
    await button(page, 'Save draft').click();
    await expect(page.getByText(/Saved privately/)).toBeVisible();
    expect(log.saves.at(-1)).toMatchObject(withDestination('Synthetic Coast', 10.2222, 76.2222));
    expect(JSON.stringify(log.saves.at(-1))).not.toMatch(/10\.1111|76\.1111/);
    // The title suggested from the removed stop goes with it, although the place name was changed since.
    expect(log.saves.at(-1)!.title).toBe('Synthetic Coast journey');
    expect(JSON.stringify(log.saves.at(-1))).not.toContain('Private point');
  });

  test('publish: nothing is sent before the sheet button; Place renames only; failure keeps the words', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    const draft = await seed(request, { title: 'Journey 43', stops: [stop(1, 'Harbour step', 10.4, 76.4)] });
    let fail = true;
    await page.route('**/api/journeys', route => fail ? route.fulfill({ status: 503, json: { error: 'Journey could not be saved. Please try again.' } }) : route.continue());
    await page.goto(`/create?draft=${draft.id}`);
    // A short drag does nothing.
    const box = (await publishSwipe(page).boundingBox())!;
    await page.mouse.move(box.x + 24, box.y + box.height / 2); await page.mouse.down();
    await page.mouse.move(box.x + 70, box.y + box.height / 2, { steps: 4 }); await page.mouse.up();
    const ready = page.getByRole('dialog', { name: 'Ready to publish?' });
    await expect(ready).toHaveCount(0);
    // A full drag opens the review sheet and sends nothing.
    await page.mouse.move(box.x + 24, box.y + box.height / 2); await page.mouse.down();
    await page.mouse.move(box.x + box.width - 8, box.y + box.height / 2, { steps: 10 }); await page.mouse.up();
    await expect(ready).toBeVisible();
    await expect(ready.getByLabel('Public journey title')).toHaveValue('Harbour step journey');
    await expect(ready.getByLabel('Public journey place')).toHaveValue('Harbour step');
    await ready.getByRole('button', { name: 'Keep editing' }).click();
    await expect(ready).toHaveCount(0);
    expect(log.saves).toHaveLength(0);

    await publishSwipe(page).click();
    await ready.getByLabel('Public journey place').fill('');
    await expect(ready.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled();
    await ready.getByLabel('Public journey place').fill('Synthetic Coast');
    await ready.getByLabel('Public journey title').fill('Synthetic published title');
    expect(log.saves).toHaveLength(0);
    await ready.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(alertText(page, 'Journey could not be saved')).toBeVisible();
    expect(log.saves).toHaveLength(1);
    expect(log.saves[0]).toMatchObject({ status: 'published', title: 'Synthetic published title', ...withDestination('Synthetic Coast', 10.4, 76.4) });
    await publishSwipe(page).click();
    await expect(ready.getByLabel('Public journey title')).toHaveValue('Synthetic published title');
    await expect(ready.getByLabel('Public journey place')).toHaveValue('Synthetic Coast');
    fail = false;
    await ready.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByText('Journey published', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Public journey URL')).toHaveValue(`https://journey.example/journey/${draft.id}`);
    await expect(page.getByRole('link', { name: 'View Journey' })).toHaveAttribute('href', `/journey/${draft.id}`);
    await expect(page).toHaveURL(new RegExp(`/create\\?published=${draft.id}`));
    await noOverflow(page);
    await page.reload();
    await expect(page.getByLabel('Public journey URL')).toHaveValue(`https://journey.example/journey/${draft.id}`);
    // Anyone can now read it.
    const visitor = await page.context().browser()!.newContext();
    const other = await visitor.newPage();
    await other.goto(`http://localhost:3200/journey/${draft.id}`);
    await expect(other.getByRole('heading', { level: 1 })).toHaveText('Synthetic published title');
    await visitor.close();
  });

  test('published journey: edits send nothing until republish is confirmed; a photo upload asks first', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    const live = await seed(request, { title: 'Synthetic live', status: 'published', ...withDestination('Lighthouse', 10.6, 76.6), stops: [stop(1, 'Lighthouse', 10.6, 76.6)] });
    await page.goto(`/create?edit=${live.id}`);
    await button(page, 'Settings').click();
    const settings = page.getByRole('dialog', { name: 'Edit Journey' });
    await settings.getByLabel('Journey title').fill('Synthetic live edited');
    await settings.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Edits kept on this page.' })).toBeVisible();
    await page.getByRole('button', { name: /^Edit stop 1:/ }).click();
    await page.getByRole('textbox', { name: 'Note', exact: true }).fill('Edited note');
    await button(page, 'Save stop').click();
    await expect(sheet(page, 'Edit stop')).toHaveCount(0);
    await button(page, 'Save edits').click();

    const consent = page.getByRole('alertdialog', { name: 'Upload and publish changes?' });
    await page.getByRole('button', { name: /^Edit stop 1:/ }).click();
    await page.getByLabel('Stop photo (optional)').setInputFiles(photo);
    await consent.getByRole('button', { name: 'Keep editing' }).click();
    await button(page, 'Close stop editor').click();
    await button(page, 'Cover').click();
    await page.getByLabel('Cover image (optional)').setInputFiles(photo);
    await consent.getByRole('button', { name: 'Keep editing' }).click();
    await button(page, 'Close cover photo options').click();

    await publishSwipe(page).click();
    const republish = page.getByRole('alertdialog', { name: 'Republish journey?' });
    await republish.getByRole('button', { name: 'Keep editing' }).click();
    expect(log.saves).toHaveLength(0);
    expect(log.images).toHaveLength(0);
    expect((await stored(request, live.id))!.title).toBe('Synthetic live');
    await publishSwipe(page).click();
    await republish.getByRole('button', { name: 'Republish', exact: true }).click();
    await expect(page.getByText('Journey published', { exact: true })).toBeVisible();
    expect(log.saves).toHaveLength(1);
    expect(log.saves[0]).toMatchObject({ title: 'Synthetic live edited', status: 'published', stops: [{ description: 'Edited note' }] });
    expect(log.images).toHaveLength(0);
  });

  test('published journey: a confirmed photo upload saves and uploads', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    const live = await seed(request, { title: 'Synthetic live photo', status: 'published', ...withDestination('Lighthouse', 10.6, 76.6), stops: [stop(1, 'Lighthouse', 10.6, 76.6)] });
    await page.goto(`/create?edit=${live.id}`);
    await button(page, 'Cover').click();
    await page.getByLabel('Cover image (optional)').setInputFiles(photo);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Publish and upload' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Photo uploaded. Your journey is updated.' })).toBeVisible();
    expect(log.images).toHaveLength(1);
    expect(log.saves.at(-1)!.cover_image_path).toBeTruthy();
    await expect(page).toHaveURL(new RegExp(`/create\\?edit=${live.id}`));
  });

  test('current location is captured once, and a camera-sized photo is made smaller before upload', async ({ page, context, request }) => {
    await page.addInitScript(() => {
      const state = { denied: true, captures: 0 };
      const original = window.fetch;
      Object.assign(window, { gps: state, uploaded: 0 });
      window.fetch = (...args) => {
        if (String(args[0]).endsWith('/images') && args[1]?.body instanceof FormData) Object.assign(window, { uploaded: (args[1].body.get('file') as File).size });
        return original(...args);
      };
      Object.defineProperty(navigator, 'geolocation', { value: {
        getCurrentPosition(success: PositionCallback, failure: PositionErrorCallback) { state.captures++; if (state.denied) failure({ code: 1 } as GeolocationPositionError); else success({ coords: { latitude: 10.8, longitude: 76.8, accuracy: 5 }, timestamp: Date.now() } as GeolocationPosition); },
        watchPosition() { throw new Error('Create must never watch GPS'); },
      } });
    });
    const log = await prepare(page, context);
    const draft = await seed(request);
    await page.goto(`/create?draft=${draft.id}`);
    await openNewStop(page);
    await page.getByLabel('Stop name · required').fill('Here');
    await button(page, 'Use my current location').click();
    await expect(alertText(page, 'Location permission denied')).toBeVisible();
    await page.evaluate(() => { (window as unknown as { gps: { denied: boolean } }).gps.denied = false; });
    await button(page, 'Use my current location').click();
    await expect(pinDialog(page).getByLabel('Pin latitude')).toHaveValue('10.8');
    await pinDialog(page).getByRole('button', { name: 'Save stop location' }).click();
    const camera = Buffer.concat([await sharp({ create: { width: 4032, height: 3024, channels: 3, background: '#2f815a' } }).jpeg().toBuffer(), Buffer.alloc(8 * 1024 * 1024)]);
    await page.getByLabel('Stop photo (optional)').setInputFiles({ name: 'camera.jpeg', mimeType: 'image/jpeg', buffer: camera });
    await expect(page.getByRole('status').filter({ hasText: 'Photo uploaded and draft saved.' })).toBeVisible({ timeout: 20000 });
    const size = await page.evaluate(() => (window as unknown as { uploaded: number }).uploaded);
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThan(camera.length / 2);
    expect(log.saves.at(-1)!.stops[0]).toMatchObject({ name: 'Here', latitude: 10.8, longitude: 76.8, mapbox_place_id: null });
    expect(await page.evaluate(() => (window as unknown as { gps: { captures: number } }).gps.captures)).toBe(2);
  });

  test('invalid cover photos do not upload and a non-JSON hosting error is friendly', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    const draft = await seed(request);
    await page.route('**/api/journeys/*/images', route => route.fulfill({ status: 413, contentType: 'text/plain', body: 'FUNCTION_PAYLOAD_TOO_LARGE' }));
    await page.goto(`/create?draft=${draft.id}`);
    await button(page, 'Cover photo').click();
    const cover = page.getByRole('dialog', { name: 'Journey cover' });
    const input = cover.getByLabel('Cover image (optional)');
    await input.setInputFiles({ name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([255, 216, 255, 0, 0, 0]) });
    await expect(cover.getByRole('alert')).toContainText("couldn't be processed");
    await input.setInputFiles({ name: 'large.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(15 * 1024 * 1024 + 1) });
    await expect(cover.getByRole('alert')).toContainText('15 MB');
    expect(log.images).toHaveLength(0);
    await input.setInputFiles(photo);
    await expect(cover.getByRole('alert')).toContainText('still too large to upload');
    expect(log.images).toHaveLength(1);
    expect(log.saves.at(-1)!.cover_image_path).toBeNull();
  });

  test('unsaved changes: back asks, and rotating an upright tablet keeps them', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    const draft = await seed(request, { title: 'Synthetic rotate', stops: [stop(1, 'Rotate stop', 10.7, 76.7)] });
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.goto('/create');
    await page.getByRole('link', { name: `Continue: ${draft.title}`, exact: true }).click();
    await expect(card(page)).toBeVisible();
    await button(page, 'Settings').click();
    const settings = page.getByRole('dialog', { name: 'Edit Journey' });
    await settings.getByLabel('Journey title').fill('Synthetic rotate renamed');
    await settings.getByRole('button', { name: 'Close journey settings' }).click();
    await expect(page.getByText(/Unsaved changes/)).toBeVisible();
    await button(page, 'Go back').click();
    const discard = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' });
    await discard.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page).toHaveURL(new RegExp(`draft=${draft.id}`));

    await page.setViewportSize({ width: 1180, height: 820 });
    await expect(page.getByLabel('Journey title', { exact: true })).toHaveValue('Synthetic rotate renamed');
    await expect(card(page)).toHaveCount(0);
    await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Typed in landscape');
    await page.setViewportSize({ width: 820, height: 1180 });
    await button(page, 'Settings').click();
    await expect(settings.getByRole('textbox', { name: 'Journey description (optional)', exact: true })).toHaveValue('Typed in landscape');
    await settings.getByRole('button', { name: 'Close journey settings' }).click();
    expect(log.saves).toHaveLength(0);
    await button(page, 'Go back').click();
    await discard.getByRole('button', { name: 'Discard' }).click();
    await expect(page).toHaveURL(/\/create$/);
    expect((await stored(request, draft.id))!.title).toBe('Synthetic rotate');
    // Discarded work is not offered again.
    await page.getByRole('link', { name: `Continue: ${draft.title}`, exact: true }).click();
    await expect(card(page)).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(log.errors).toEqual([]);
  });

  test('rotation: typed text keeps the stop sheet on screen until it closes; an untouched sheet closes', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    const draft = await seed(request, { title: 'Synthetic turn', stops: [stop(1, 'Turn stop', 10.7, 76.7)] });
    const upright = { width: 820, height: 1180 }, sideways = { width: 1180, height: 820 };
    await page.setViewportSize(upright);
    await page.goto(`/create?draft=${draft.id}`);
    await page.getByRole('button', { name: /^Edit stop 1:/ }).click();
    await page.setViewportSize(sideways);
    await expect(page.getByLabel('Journey title', { exact: true })).toBeVisible();
    await expect(page.locator('dialog[open]')).toHaveCount(0);

    await page.setViewportSize(upright);
    await page.getByRole('button', { name: /^Edit stop 1:/ }).click();
    const editing = sheet(page, 'Edit stop');
    await editing.getByRole('textbox', { name: 'Note', exact: true }).fill('Typed before turning');
    await page.setViewportSize(sideways);
    await expect(editing.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue('Typed before turning');
    await expect(card(page)).toBeVisible();
    await expect(page.getByLabel('Journey title', { exact: true })).toHaveCount(0);
    await button(page, 'Save stop').click();
    await expect(editing).toHaveCount(0);
    expect(log.saves).toHaveLength(1);
    expect(log.saves[0].stops[0]).toMatchObject({ name: 'Turn stop', description: 'Typed before turning', latitude: 10.7, longitude: 76.7 });
    // The sheet is gone, so the website builder takes over.
    await expect(page.getByLabel('Journey title', { exact: true })).toBeVisible();
    await expect(card(page)).toHaveCount(0);
  });

  test('link taps with unsaved changes ask first', async ({ page, context, request }) => {
    await prepare(page, context);
    const draft = await seed(request, { title: 'Synthetic links' });
    await page.goto(`/create?draft=${draft.id}`);
    await renameInSettings(page, 'Synthetic links edited');
    const link = page.getByRole('navigation', { name: 'Mobile navigation' }).locator('a:not([href^="/create"])').first();
    const href = (await link.getAttribute('href'))!;
    const ask = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' });
    await link.click();
    await ask.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page).toHaveURL(new RegExp(`draft=${draft.id}`));
    await expect(page.getByRole('heading', { level: 1, name: 'Synthetic links edited' })).toBeVisible();
    await link.click();
    await ask.getByRole('button', { name: 'Discard' }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe(href.split('?')[0]);
    expect(await copies(page)).toEqual([]);
  });

  test('browser Back keeps a copy that can be restored or declined; saving clears it', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    const draft = await seed(request, { title: 'Synthetic back' });
    const open = async () => { await page.getByRole('link', { name: `Continue: ${draft.title}`, exact: true }).click(); await expect(page).toHaveURL(new RegExp(`draft=${draft.id}`)); };
    const restore = page.getByRole('alertdialog', { name: 'Restore unsaved changes?' });
    const edit = async () => {
      await renameInSettings(page, 'Synthetic back edited');
      await expect.poll(() => copies(page)).toHaveLength(1);
      await page.goBack();
      await expect(page.getByRole('link', { name: `Continue: ${draft.title}`, exact: true })).toBeVisible();
      await open();
    };
    await page.goto('/create');
    await open();
    await edit();
    await restore.getByRole('button', { name: 'Discard them' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Synthetic back' })).toBeVisible();
    expect(await copies(page)).toEqual([]);

    await edit();
    await restore.getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Synthetic back edited' })).toBeVisible();
    expect(log.saves).toHaveLength(0);
    await button(page, 'Settings').click();
    await button(page, 'Save Changes').click();
    await expect(page.getByRole('dialog', { name: 'Edit Journey' })).toHaveCount(0);
    await expect.poll(() => copies(page)).toEqual([]);
    expect((await stored(request, draft.id))!.title).toBe('Synthetic back edited');
  });

  test('publishing and logging out clear the kept copy', async ({ page, context, request }) => {
    await prepare(page, context);
    const draft = await seed(request, { title: 'Synthetic clear', stops: [stop(1, 'Clear stop', 10.7, 76.7)] });
    page.on('dialog', dialog => void dialog.accept());
    await page.goto(`/create?draft=${draft.id}`);
    await renameInSettings(page, 'Synthetic clear edited');
    await expect.poll(() => copies(page)).toHaveLength(1);
    await publishSwipe(page).click();
    await button(page, 'Publish').click();
    await expect(page.getByText('Journey published', { exact: true })).toBeVisible();
    await expect.poll(() => copies(page)).toEqual([]);

    const other = await seed(request, { title: 'Synthetic logout' });
    await page.goto(`/create?draft=${other.id}`);
    await renameInSettings(page, 'Synthetic logout edited');
    await expect.poll(() => copies(page)).toHaveLength(1);
    await page.goto('/profile/creator_a');
    expect(await copies(page)).toHaveLength(1);
    await page.getByLabel('Account settings').click();
    await button(page, 'Logout').click();
    await expect(page).toHaveURL(/\/discover/);
    expect(await copies(page)).toEqual([]);
  });

  test('after a conflict and Reload the unsaved text is offered again', async ({ page, context, request }) => {
    await prepare(page, context);
    const draft = await seed(request, { title: 'Synthetic reload' });
    page.on('dialog', dialog => void dialog.accept()); // The browser's own leave-page question.
    await page.goto(`/create?draft=${draft.id}`);
    await expect(button(page, '+ Add your first stop')).toBeVisible();
    await seed(request, { ...draft, title: 'Changed elsewhere' });
    await renameInSettings(page, 'Typed here');
    await button(page, 'Save draft').click();
    await expect(alertText(page, 'changed in another tab')).toBeVisible();
    await button(page, 'Reload').click();
    const restore = page.getByRole('alertdialog', { name: 'Restore unsaved changes?' });
    await expect(restore).toContainText('The saved journey has changed since then');
    await restore.getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Typed here' })).toBeVisible();
  });

  test('a publish whose answer is lost is confirmed from the server', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    const draft = await seed(request, { title: 'Journey 45', stops: [stop(1, 'Lost stop', 10.4, 76.4)] });
    let mode: 'never-sent' | 'answer-lost' = 'never-sent';
    await page.route('**/api/journeys', async route => { if (mode === 'answer-lost') await route.fetch(); await route.abort(); });
    await page.goto(`/create?draft=${draft.id}`);
    await publishSwipe(page).click();
    await button(page, 'Publish').click();
    await expect(alertText(page, 'We could not confirm that your changes were published.')).toBeVisible();
    await expect(page.getByText(/Save not confirmed/)).toBeVisible();
    await expect(page.getByText('Journey published', { exact: true })).toHaveCount(0);
    mode = 'answer-lost';
    await publishSwipe(page).click();
    await button(page, 'Publish').click();
    await expect(page.getByText('Journey published', { exact: true })).toBeVisible();
    expect(log.saves).toHaveLength(2);
    expect((await stored(request, draft.id))!.status).toBe('published');
    // The old draft link now opens the published journey's editor.
    await page.goto(`/create?draft=${draft.id}`);
    await expect(page).toHaveURL(new RegExp(`/create\\?edit=${draft.id}`));
    await expect(publishSwipe(page)).toBeVisible();
  });

  test('a draft save whose answer is lost is confirmed by its content, also after a server error', async ({ page, context, request }) => {
    await prepare(page, context);
    const draft = await seed(request, { title: 'Synthetic lost draft' });
    let failed = false;
    await page.route('**/api/journeys', async route => { await route.fetch(); if (failed) await route.fulfill({ status: 503, json: { error: 'Journey could not be saved.' } }); else await route.abort(); });
    await page.goto(`/create?draft=${draft.id}`);
    for (const title of ['Lost answer title', 'Server error title']) {
      await renameInSettings(page, title);
      await button(page, 'Save draft').click();
      await expect(page.getByText('Draft saved. Only you can see it.')).toBeVisible();
      expect((await stored(request, draft.id))!.title).toBe(title);
      failed = true;
    }
  });

  test('a new journey whose first answer is lost can be restored and saved without a second draft', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.goto('/create');
    await page.getByLabel('Journey title').fill('Synthetic first save');
    await page.getByRole('button', { name: /Solo/ }).click();
    // Neither the save's answer nor the check after it arrives.
    await page.route('**/api/journeys', async route => { await route.fetch(); await route.abort(); });
    await page.route('**/rest/v1/journeys?*', route => route.abort());
    await button(page, 'Save Draft').click();
    // The check after a lost answer is retried for about seven seconds first.
    await expect(alertText(page, 'We could not confirm that your journey was saved.')).toBeVisible({ timeout: 15000 });
    await page.unrouteAll({ behavior: 'wait' });
    page.on('dialog', dialog => void dialog.accept());
    await page.goto('/create');
    await button(page, 'Restore').click();
    await button(page, 'Save Draft').click();
    await expect(page.getByText('Draft saved. Only you can see it.')).toBeVisible();
    const id = log.saves[0].id;
    expect(new URL(page.url()).searchParams.get('draft')).toBe(id);
    expect((await stored(request, id))!.title).toBe('Synthetic first save');
  });

  test('a republish that never arrived is not reported as published when another tab saved', async ({ page, context, request }) => {
    await prepare(page, context);
    const live = await seed(request, { title: 'Synthetic two tabs', status: 'published', ...withDestination('Lighthouse', 10.6, 76.6), stops: [stop(1, 'Lighthouse', 10.6, 76.6)] });
    await page.goto(`/create?edit=${live.id}`);
    await renameInSettings(page, 'Edit from this tab');
    // Another tab republishes, and this tab's request never reaches the server.
    await seed(request, { ...live, title: 'Edit from the other tab' });
    await page.route('**/api/journeys', route => route.abort());
    await publishSwipe(page).click();
    await button(page, 'Republish').click();
    await expect(alertText(page, 'This journey is published now. Reload to see it.')).toBeVisible();
    await expect(page.getByText('Journey published', { exact: true })).toHaveCount(0);
    expect((await stored(request, live.id))!.title).toBe('Edit from the other tab');
  });

  test('published journey: a failed photo says the changes are already public', async ({ page, context, request }) => {
    await prepare(page, context);
    const live = await seed(request, { title: 'Synthetic photo fail', status: 'published', ...withDestination('Lighthouse', 10.6, 76.6), stops: [stop(1, 'Lighthouse', 10.6, 76.6)] });
    await page.route('**/api/journeys/*/images', route => route.fulfill({ status: 500, json: { error: 'Photo upload failed. Your draft is saved.' } }));
    await page.goto(`/create?edit=${live.id}`);
    await button(page, 'Cover').click();
    await page.getByLabel('Cover image (optional)').setInputFiles(photo);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Publish and upload' }).click();
    await expect(page.getByRole('dialog', { name: 'Journey cover' }).getByRole('alert')).toHaveText('Your changes are now public, but the photo was not added. Please try again.');
  });

  test('a late GPS answer keeps the name typed while waiting', async ({ page, context, request }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'geolocation', { value: {
      getCurrentPosition(success: PositionCallback) { Object.assign(window, { answer: () => success({ coords: { latitude: 10.8, longitude: 76.8, accuracy: 5 }, timestamp: Date.now() } as GeolocationPosition) }); },
      watchPosition() { throw new Error('Create must never watch GPS'); },
    } }));
    const log = await prepare(page, context);
    const draft = await seed(request);
    await page.goto(`/create?draft=${draft.id}`);
    await openNewStop(page);
    await button(page, 'Use my current location').click();
    await page.getByLabel('Stop name · required').fill('Typed while waiting');
    await page.evaluate(() => (window as unknown as { answer: () => void }).answer());
    await expect(pinDialog(page).getByLabel('Stop name')).toHaveValue('Typed while waiting');
    await pinDialog(page).getByRole('button', { name: 'Save stop location' }).click();
    await expect(page.getByLabel('Stop name · required')).toHaveValue('Typed while waiting');
    await button(page, 'Save stop').click();
    await expect(sheet(page, 'Add stop')).toHaveCount(0);
    expect(log.saves.at(-1)!.stops[0]).toMatchObject({ name: 'Typed while waiting', latitude: 10.8, longitude: 76.8 });
  });

  test('the editor keeps one map while stops are added, renamed, moved, reordered and removed', async ({ page, context, request }) => {
    const log = await prepare(page, context);
    const draft = await seed(request, { title: 'Synthetic one map', stops: [stop(1, 'Map one', 10.1, 76.1)] });
    await page.goto(`/create?draft=${draft.id}`);
    await expect(page.getByTestId('phone-journey-map')).toHaveAttribute('data-state', 'ready', { timeout: 20000 });
    await page.locator('.mapboxgl-canvas').evaluate(canvas => canvas.setAttribute('data-kept', 'yes'));
    const pins = page.getByTestId('phone-stop-pin');
    const labels = () => pins.evaluateAll(all => all.map(pin => pin.getAttribute('aria-label')).sort());
    await addStop(page, 'Map two', [10.2, 76.2]);
    await expect.poll(labels).toEqual(['Stop 1: Map one', 'Stop 2: Map two']);
    await page.getByRole('button', { name: 'Edit stop 2: Map two' }).click();
    await page.getByLabel('Stop name · required').fill('Map renamed');
    await place(page, 10.3, 76.3);
    await button(page, 'Save stop').click();
    await expect.poll(labels).toEqual(['Stop 1: Map one', 'Stop 2: Map renamed']);
    await button(page, 'Move stop 2 earlier').click();
    await expect.poll(labels).toEqual(['Stop 1: Map renamed', 'Stop 2: Map one']);
    await button(page, 'Remove stop 1').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove', exact: true }).click();
    await expect.poll(labels).toEqual(['Stop 1: Map one']);
    await expect(page.locator('.mapboxgl-canvas[data-kept="yes"]')).toHaveCount(1);
    await expect(page.locator('.mapboxgl-map')).toHaveCount(1);
    expect(log.mapbox.filter(url => url.pathname === '/styles/v1/mapbox/satellite-streets-v12')).toHaveLength(1);
    expect(log.errors).toEqual([]);
  });

  test('an empty journey shows Buddy, and short screens get the smaller card with two by two actions', async ({ page, context, request }) => {
    await prepare(page, context);
    const draft = await seed(request, { title: 'Synthetic buddy' });
    await page.goto(`/create?draft=${draft.id}`);
    const buddy = page.locator('[data-buddy-scene]');
    await expect(buddy).toBeVisible();
    await expect(buddy).toHaveAttribute('aria-hidden', 'true');
    await addStop(page, 'Buddy leaves');
    await expect(buddy).toHaveCount(0);
    for (const [width, height, cardHeight, columns] of [[390, 844, 328, 1], [390, 719, 252, 2], [320, 568, 252, 2]]) {
      await page.setViewportSize({ width, height });
      await expect.poll(async () => Math.round((await card(page).boundingBox())!.height)).toBe(cardHeight);
      const boxes = await page.getByRole('group', { name: 'Journey actions' }).getByRole('button').evaluateAll(all => all.map(item => { const box = item.getBoundingClientRect(); return { x: Math.round(box.x), y: Math.round(box.y), height: box.height }; }));
      expect(boxes).toHaveLength(4);
      expect(new Set(boxes.map(box => box.x)).size).toBe(columns);
      expect(new Set(boxes.map(box => box.y)).size).toBe(4 / columns);
      for (const box of boxes) expect(box.height).toBeGreaterThanOrEqual(44);
      await noOverflow(page);
      await page.screenshot({ path: test.info().outputPath(`editor-${width}x${height}.png`) });
    }
  });

  test('sign-in has an eye button for the password, hidden again after visiting sign-up', async ({ page }) => {
    await page.goto('/login');
    const field = page.getByLabel('Password', { exact: true });
    await field.fill('synthetic-password');
    await expect(field).toHaveAttribute('type', 'password');
    const show = button(page, 'Show password');
    await expect(show.locator('svg')).toBeVisible();
    await expect(show).toHaveText('');
    await expect(show).toHaveAttribute('type', 'button');
    await show.click();
    await expect(field).toHaveAttribute('type', 'text');
    await expect(field).toHaveValue('synthetic-password');
    await button(page, 'Hide password').click();
    await expect(field).toHaveAttribute('type', 'password');
    await show.click();
    await page.getByRole('button', { name: 'New to Journey? Sign up' }).click();
    await page.getByRole('button', { name: /Already have an account|Log in instead|Have an account/ }).click();
    await expect(field).toHaveAttribute('type', 'password');
    await expect(page).toHaveURL(/\/login/);
  });

  test('a newer save elsewhere shows the conflict and Reload while the text stays', async ({ page, context, request }) => {
    await prepare(page, context);
    const draft = await seed(request, { title: 'Synthetic conflict' });
    await page.goto(`/create?draft=${draft.id}`);
    await expect(button(page, '+ Add your first stop')).toBeVisible();
    await seed(request, { ...draft, title: 'Changed elsewhere' });
    await openNewStop(page);
    await page.getByLabel('Stop name · required').fill('Typed stop');
    await page.getByRole('textbox', { name: 'Note', exact: true }).fill('Typed note');
    await button(page, 'Save stop').click();
    const add = sheet(page, 'Add stop');
    await expect(add.getByRole('alert')).toContainText('changed in another tab');
    await expect(add.getByRole('button', { name: 'Reload' })).toBeVisible();
    await expect(add.getByLabel('Stop name · required')).toHaveValue('Typed stop');
    await expect(add.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue('Typed note');
    await add.getByRole('button', { name: 'Close stop editor' }).click();
    await page.getByRole('alertdialog', { name: 'Discard stop changes?' }).getByRole('button', { name: 'Discard' }).click();
    await button(page, 'Save draft').click();
    await expect(alertText(page, 'changed in another tab')).toBeVisible();
    await button(page, 'Reload').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Changed elsewhere' })).toBeVisible();
  });

  test('a journey first saved sideways shows in the phone editor when upright; no destination is needed', async ({ page, context }) => {
    const log = await prepare(page, context);
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.goto('/create');
    await page.getByLabel('Journey title', { exact: true }).fill('Synthetic sideways');
    await page.getByRole('button', { name: /Solo/ }).click();
    await button(page, 'Save Draft').click();
    await expect(page).toHaveURL(/draft=/);
    expect(log.saves[0]).toMatchObject({ destination_slug: null });
    await page.setViewportSize({ width: 820, height: 1180 });
    await expect(page.getByRole('heading', { level: 1, name: 'Synthetic sideways' })).toBeVisible();
    await expect(button(page, '+ Add your first stop')).toBeVisible();
    await expect(button(page, 'Create my journey')).toHaveCount(0);
  });
});
