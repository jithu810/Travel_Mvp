import { selectEditorDestination,selectMapboxDestination } from '../fixtures/editor-destination';
import { expect,test,type BrowserContext } from '@playwright/test';
import { validateJourney } from '../../src/lib/journey/editor';
import { imageExtension } from '../../src/lib/journey/image-validation';
const builderOnly = 'Website builder only: phones use the app-like editor, covered in phone-create.spec.ts.';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
async function authenticate(context: BrowserContext) {
  const user = { id: '10000000-0000-0000-0000-000000000001',aud: 'authenticated',role: 'authenticated',email: 'creator@example.com',app_metadata: { provider: 'email' },user_metadata: { display_name: 'Test Creator' } };
  const token = `${encode({ alg: 'HS256',typ: 'JWT' })}.${encode({ sub: user.id,role: 'authenticated',exp: Math.floor(Date.now()/1000)+3600 })}.test-signature`;
  const session = { access_token: token,refresh_token: 'test-refresh',expires_at: Math.floor(Date.now()/1000)+3600,expires_in: 3600,token_type: 'bearer',user };
  await context.addCookies([{ name: 'sb-127-auth-token',value: `base64-${encode(session)}`,domain: 'localhost',path: '/' }]);
}
test('server validation rejects empty publish and image signature spoofing', () => {
  const base = { id: '20000000-0000-0000-0000-000000000099',title: 'Route',destination_slug: 'varkala',traveler_type: 'couple',description: '',duration_days: 1,status: 'published',updated_at: null,cover_image_path: null,stops: [] };
  expect(validateJourney(base)).toContain('at least one stop');
  expect(imageExtension(new TextEncoder().encode('<script>hello</script>'),'image/png')).toBeNull();
  expect(imageExtension(new Uint8Array([137,80,78,71,13,10,26,10]),'image/png')).toBe('png');
});
test('authenticated create/search/reorder/upload/draft refresh/publish/public discovery (mock services)', async ({ page,context,browser },testInfo) => {
  test.skip(test.info().project.name === 'mobile', builderOnly);
  // Reproduce the capability available on an HTTP LAN origin.
  await page.addInitScript(() => Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true }));
  await authenticate(context);
  const places = [{ name: 'Varkala Cliff',latitude: 8.737,longitude: 76.703 },{ name: 'Varkala Beach',latitude: 8.733,longitude: 76.705 },{ name: 'Kappil Beach',latitude: 8.78,longitude: 76.67 }];
  const requests: string[] = [];
  const saved: { destination_slug: string; stops: { name: string; mapbox_place_id: unknown }[] }[] = [];
  page.on('request',request => { requests.push(request.url()); if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/journeys') saved.push(request.postDataJSON()); });
  await page.route('**/search/geocode/v6/forward?**',async route => {
    const url = new URL(route.request().url());
    expect(url.searchParams.has('permanent')).toBe(false);
    const place = places.find(item => item.name === url.searchParams.get('q'))!;
    await route.fulfill({ json: { features: [{ id: `mapbox-${place.name}`,geometry: { coordinates: [place.longitude,place.latitude] },properties: { name: place.name,full_address: `${place.name}, Kerala, India`,mapbox_id: `mapbox-${place.name}` } }] } });
  });
  await page.goto('/create');
  await expect(page.getByRole('heading',{ name: 'Journey information' })).toBeVisible();
  await page.getByLabel('Journey title',{ exact: true }).fill(`3 Days in Varkala ${testInfo.project.name}`);
  await selectEditorDestination(page, 'varkala');
  await page.getByRole('button', { name: /Couple/ }).click();
  await page.getByRole('spinbutton', { name: 'Duration in days' }).fill('3');
  for (const place of places) {
    await page.getByRole('combobox',{ name: 'Search for a place' }).fill(place.name);
    const suggestion = page.getByRole('option',{ name: `${place.name}, Kerala, India` });
    await expect(suggestion).toBeVisible();
    if (place.name === 'Varkala Beach') await page.getByRole('combobox',{ name: 'Search for a place' }).press('Enter');
    else if (place.name === 'Varkala Cliff') await suggestion.getByTestId('add-place').click();
    else await suggestion.click();
    await page.getByRole('dialog',{ name: 'Choose stop location' }).getByRole('button',{ name: 'Save stop location' }).click();
    await expect(page.getByRole('combobox',{ name: 'Search for a place' })).toHaveValue('');
    await expect(page.getByTestId('editor-stop').last().getByLabel('Stop name')).toBeFocused();
    await expect(page.getByTestId('editor-stop').last().locator('details')).toHaveAttribute('open', '');
  }
  await page.getByRole('combobox',{ name: 'Search for a place' }).fill('Varkala Cliff');
  await page.getByRole('option',{ name: 'Varkala Cliff, Kerala, India' }).getByTestId('add-place').click();
  const duplicate = page.getByRole('dialog',{ name: 'Choose stop location' });
  await duplicate.getByRole('button',{ name: 'Save stop location' }).click();
  await expect(duplicate.getByRole('alert')).toContainText('already in your stops');
  await page.keyboard.press('Escape');
  await expect(duplicate).toHaveCount(0);
  await expect(page.getByTestId('editor-stop')).toHaveCount(3);
  await page.getByRole('button',{ name: 'Move Kappil Beach up' }).click();
  await expect(page.getByTestId('editor-stop').getByRole('heading')).toHaveText(['1. Varkala Cliff','2. Kappil Beach','3. Varkala Beach']);
  await expect(page.getByTestId('route-marker')).toHaveCount(3);
  await expect(page.getByLabel('Latitude',{ exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Longitude',{ exact: true })).toHaveCount(0);
  if (!(await page.getByTestId('editor-stop').first().locator('details').evaluate(details => details.hasAttribute('open')))) await page.getByTestId('editor-stop').first().getByText('Details & photo',{ exact: true }).click();
  await page.getByTestId('editor-stop').first().getByLabel('Stop description').fill('Go around sunset for the cliff view.');
  await page.getByTestId('editor-stop').first().getByRole('combobox',{ name: 'Day',exact: true }).selectOption('1');
  await page.getByTestId('editor-stop').first().getByLabel('Rating (optional)').fill('4.5');
  const largeImage = Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB9sAAAAASUVORK5CYII=','base64'),Buffer.alloc(14 * 1024 * 1024)]);
  await page.getByLabel('Cover image (optional)').setInputFiles({ name: 'test.png',mimeType: 'image/png',buffer: largeImage });
  await expect(page.getByRole('status').filter({ hasText: 'Photo uploaded and draft saved.' })).toBeVisible();
  await page.getByRole('button',{ name: 'Save Draft',exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible();
  // Mapbox ids are never sent; the catalog destination keeps its slug.
  expect(saved.length).toBeGreaterThan(0);
  for (const payload of saved) { expect(payload.destination_slug).toBe('varkala'); for (const stop of payload.stops) expect(stop.mapbox_place_id).toBeNull(); }
  expect(saved.some(payload => payload.stops.length === 3)).toBe(true);
  await page.getByTestId('editor-stop').first().getByLabel('Stop photo (optional)').setInputFiles({ name: 'stop.png',mimeType: 'image/png',buffer: largeImage });
  await expect(page.getByRole('status').filter({ hasText: 'Photo uploaded and draft saved.' })).toBeVisible();
  for (const input of [page.getByLabel('Cover image (optional)'),page.getByTestId('editor-stop').first().getByLabel('Stop photo (optional)')]) {
    await input.setInputFiles({ name: 'too-large.png',mimeType: 'image/png',buffer: Buffer.alloc(15 * 1024 * 1024 + 1) });
    await expect(page.getByRole('alert').filter({ hasText: 'Image must be 15 MB or smaller.' })).toBeVisible();
  }
  const draftUrl = page.url();
  const id = new URL(draftUrl).searchParams.get('draft');
  expect(id).toBeTruthy();
  const invalidImage = await page.request.post(`/api/journeys/${id}/images`,{ headers: { Origin: 'http://localhost:3200' },multipart: { file: { name: 'fake.png',mimeType: 'image/png',buffer: Buffer.from('<html>not an image</html>') } } });
  expect(invalidImage.status()).toBe(400);
  const oversized = await page.request.post(`/api/journeys/${id}/images`,{ headers: { Origin: 'http://localhost:3200' },multipart: { file: { name: 'large.png',mimeType: 'image/png',buffer: Buffer.alloc(15 * 1024 * 1024 + 1) } } });
  expect(oversized.status()).toBe(413);
  expect((await oversized.json()).error).toBe('Image must be 15 MB or smaller.');
  const wrongOrigin = await page.request.post('/api/journeys',{ headers: { Origin: 'https://example.com' },data: {} });
  expect(wrongOrigin.status()).toBe(403);
  await page.reload();
  await expect(page.getByLabel('Journey title')).toHaveValue(`3 Days in Varkala ${testInfo.project.name}`);
  await expect(page.getByTestId('editor-stop').getByRole('heading')).toHaveText(['1. Varkala Cliff','2. Kappil Beach','3. Varkala Beach']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('builder.png'),fullPage: true });
  const anonymous = await browser.newContext();
  const visitor = await anonymous.newPage();
  const anonymousSave = await anonymous.request.post('http://localhost:3200/api/journeys',{ headers: { Origin: 'http://localhost:3200' },data: {} });
  expect(anonymousSave.status()).toBe(401);
  await visitor.goto(`http://localhost:3200/journey/${id}`);
  await expect(visitor.getByRole('heading',{ name: 'This path ends here.' })).toBeVisible();
  await visitor.goto(`http://localhost:3200/create?draft=${id}`);
  await expect(visitor).toHaveURL(/\/login\?next=/);
  await page.getByRole('button',{ name: 'Publish Journey',exact: true }).click();
  await expect(page.getByRole('heading',{ name: `3 Days in Varkala ${testInfo.project.name}`,exact: true })).toBeVisible();
  await expect(page.getByLabel('Public journey URL')).toHaveValue(`https://journey.example/journey/${id}`);
  await expect(page).toHaveURL(new RegExp(`/create\\?published=${id}`));
  await page.reload();
  await expect(page.getByLabel('Public journey URL')).toHaveValue(`https://journey.example/journey/${id}`);
  await page.getByRole('link',{ name: 'View Journey',exact: true }).click();
  await expect(page.getByRole('heading',{ level: 1 })).toHaveText(`3 Days in Varkala ${testInfo.project.name}`);
  await visitor.goto(`http://localhost:3200/journey/${id}`);
  await expect(visitor.getByRole('heading',{ level: 1 })).toHaveText(`3 Days in Varkala ${testInfo.project.name}`);
  await visitor.goto('http://localhost:3200/destination/varkala?traveler=couple');
  await expect(visitor.getByRole('link',{ name: `Open journey: 3 Days in Varkala ${testInfo.project.name}` })).toBeVisible();
  expect(requests.some(url => /directions|optimization|routing/.test(url))).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goto(draftUrl);
  await expect(page.getByRole('heading',{ name: 'This path ends here.' })).toBeVisible();
  await anonymous.close();
});

test('search recovery only adds selected places and save errors preserve the builder', async ({ page,context }) => {
  test.skip(test.info().project.name === 'mobile', builderOnly);
  await authenticate(context);
  await page.route('**/search/geocode/v6/forward?**',route => route.fulfill({ status: 403,json: { message: 'Forbidden' } }));
  await page.goto('/create');
  await page.getByRole('button',{ name: 'Publish Journey',exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Enter a journey title' })).toBeVisible();
  await page.getByLabel('Journey title').fill('Selected landmark journey');
  await selectEditorDestination(page, 'varkala');
  await page.getByRole('button', { name: /Solo/ }).click();
  await page.getByRole('combobox',{ name: 'Search for a place' }).fill('Unlisted landmark');
  await expect(page.getByRole('alert').filter({ hasText: 'Place search is unavailable' })).toBeVisible();
  await page.getByRole('combobox',{ name: 'Search for a place' }).press('Enter');
  await expect(page.getByTestId('editor-stop')).toHaveCount(0);
  await expect(page.getByText('Add a place manually',{ exact: true })).toHaveCount(0);
  await page.route('**/search/geocode/v6/forward?**',route => route.fulfill({ json: { features: [{ id: 'mapbox-viewpoint',geometry: { coordinates: [76.70,8.74] },properties: { name: 'Sunset viewpoint',full_address: 'Sunset viewpoint, Kerala, India' } }] } }));
  await page.getByRole('combobox',{ name: 'Search for a place' }).fill('Sunset viewpoint');
  await page.getByRole('option',{ name: 'Sunset viewpoint, Kerala, India' }).click();
  const pin = page.getByRole('dialog',{ name: 'Choose stop location' });
  await expect(pin.getByLabel('Stop name')).toHaveValue('Sunset viewpoint');
  await pin.getByRole('button',{ name: 'Save stop location' }).click();
  await expect(page.getByTestId('editor-stop').getByRole('heading')).toHaveText('1. Sunset viewpoint');
  await page.getByLabel('Cover image (optional)').setInputFiles({ name: 'unsafe.svg',mimeType: 'image/svg+xml',buffer: Buffer.from('<svg/>') });
  await expect(page.getByRole('alert').filter({ hasText: 'Choose a JPEG, PNG or WebP image' })).toBeVisible();
  await page.route('**/api/journeys',route => {
    const payload = route.request().postDataJSON();
    expect(payload.stops[0]).toMatchObject({ name: 'Sunset viewpoint',latitude: 8.74,longitude: 76.70,mapbox_place_id: null });
    expect(payload.destination_slug).toBe('varkala');
    return route.fulfill({ status: 503,json: { error: 'Journey could not be saved. Please try again.' } });
  });
  await page.getByRole('button',{ name: 'Save Draft',exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Journey could not be saved' })).toBeVisible();
  await expect(page.getByLabel('Journey title')).toHaveValue('Selected landmark journey');
  await expect(page.getByTestId('editor-stop')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('a Mapbox-only destination saves the typed name and the placed pin, never the Mapbox result', async ({ page,context }) => {
  test.skip(test.info().project.name === 'mobile', builderOnly);
  await authenticate(context);
  await page.route(url => url.pathname.endsWith('/search/geocode/v6/forward') && !!url.searchParams.get('types'),route => route.fulfill({ json: { features: [{ id: 'mapbox-paris',geometry: { coordinates: [2.3522,48.8566] },properties: { name: 'Paris',full_address: 'Paris, France',feature_type: 'place' } }] } }));
  await page.goto('/create');
  await page.getByLabel('Journey title',{ exact: true }).fill('Mapbox destination journey');
  await selectMapboxDestination(page,'paris',/Paris, France/,{ latitude: 48.9,longitude: 2.4 });
  await page.getByRole('button',{ name: /Solo/ }).click();
  const payloads: { destination_slug: string; destination_name: string; destination_latitude: number; destination_longitude: number }[] = [];
  await page.route('**/api/journeys',route => { payloads.push(route.request().postDataJSON()); return route.fulfill({ status: 503,json: { error: 'Journey could not be saved. Please try again.' } }); });
  await page.getByRole('button',{ name: 'Save Draft',exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Journey could not be saved' })).toBeVisible();
  expect(payloads).toHaveLength(1);
  expect(payloads[0]).toMatchObject({ destination_name: 'paris',destination_slug: 'paris',destination_latitude: 48.9,destination_longitude: 2.4 });
});

test('a legacy draft stop that loaded with a Mapbox id saves with null', async ({ page,context,request }) => {
  test.skip(test.info().project.name === 'mobile', builderOnly);
  await authenticate(context);
  const id = crypto.randomUUID();
  const token = `${encode({ alg: 'HS256',typ: 'JWT' })}.${encode({ sub: '10000000-0000-0000-0000-000000000001',role: 'authenticated',exp: Math.floor(Date.now()/1000)+3600 })}.test-signature`;
  const seeded = await request.post('http://127.0.0.1:54329/rest/v1/rpc/save_journey',{ headers: { Authorization: `Bearer ${token}` },data: { payload: { id,title: 'Legacy draft',destination_slug: 'varkala',traveler_type: 'solo',duration_days: 1,description: '',cover_image_path: null,status: 'draft',updated_at: null,stops: [{ id: crypto.randomUUID(),sequence: 1,name: 'Legacy stop',latitude: 8.74,longitude: 76.7,mapbox_place_id: 'legacy-mapbox-id',description: '',photo_path: null,rating: null,day_number: null }] } } });
  expect(seeded.ok()).toBe(true);
  const storedId = async () => (await (await request.get(`http://127.0.0.1:54329/rest/v1/journey_stops?journey_id=eq.${id}`,{ headers: { Authorization: `Bearer ${token}` } })).json())[0].mapbox_place_id;
  expect(await storedId()).toBe('legacy-mapbox-id');
  await page.goto(`/create?draft=${id}`);
  await expect(page.getByTestId('editor-stop')).toHaveCount(1);
  const saveRequest = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/journeys');
  await page.getByRole('button',{ name: 'Save Draft',exact: true }).click();
  const payload = (await saveRequest).postDataJSON();
  expect(payload.stops.map((stop: { mapbox_place_id: unknown }) => stop.mapbox_place_id)).toEqual([null]);
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible();
  expect(await storedId()).toBeNull();
  // An older open tab may still send an id: the server drops it.
  const { updated_at } = (await (await request.get(`http://127.0.0.1:54329/rest/v1/journeys?id=eq.${id}`,{ headers: { Authorization: `Bearer ${token}` } })).json())[0];
  const old = await page.request.post('/api/journeys',{ headers: { Origin: 'http://localhost:3200' },data: { ...payload,updated_at,stops: [{ ...payload.stops[0],mapbox_place_id: 'old-tab-id' }] } });
  expect(old.ok()).toBe(true);
  expect(await storedId()).toBeNull();
});

test('a searched stop saves the typed name and the moved pin, and a region search never picks a catalog town', async ({ page,context }) => {
  test.skip(test.info().project.name === 'mobile', builderOnly);
  await authenticate(context);
  await page.route('**/search/geocode/v6/forward?**',route => {
    const region = !!new URL(route.request().url()).searchParams.get('types');
    return route.fulfill({ json: { features: [region
      ? { id: 'mapbox-kerala',geometry: { coordinates: [76.5,10.5] },properties: { name: 'Kerala',full_address: 'Kerala, India',feature_type: 'region' } }
      : { id: 'mapbox-cafe',geometry: { coordinates: [76.70,8.74] },properties: { name: 'Mapbox Cafe Name',full_address: 'Mapbox Cafe Name, Kerala' } }] } });
  });
  await page.goto('/create');
  await page.getByLabel('Journey title',{ exact: true }).fill('Typed name journey');
  const destination = page.getByRole('combobox',{ name: 'Destination',exact: true });
  await destination.fill('Kerala');
  await expect(page.getByRole('option').first()).toContainText('Kerala, India');
  await destination.press('Enter');
  const destinationPin = page.getByRole('dialog',{ name: 'Choose destination location' });
  await expect(destinationPin.getByLabel('Destination name')).toHaveValue('Kerala');
  await destinationPin.getByRole('button',{ name: 'Save destination' }).click();
  await expect(destination).toBeFocused();
  await page.getByRole('button',{ name: /Solo/ }).click();
  const search = page.getByRole('combobox',{ name: 'Search for a place' });
  await search.fill('our breakfast spot');
  await page.getByRole('option',{ name: 'Mapbox Cafe Name, Kerala' }).click();
  const pin = page.getByRole('dialog',{ name: 'Choose stop location' });
  await page.keyboard.press('Escape');
  await expect(pin).toHaveCount(0);
  await expect(search).toBeFocused();
  await search.fill('our breakfast spot');
  await page.getByRole('option',{ name: 'Mapbox Cafe Name, Kerala' }).click();
  await expect(pin.getByLabel('Stop name')).toHaveValue('our breakfast spot');
  await pin.getByLabel('Pin latitude').fill('8.75'); await pin.getByLabel('Pin longitude').fill('76.72');
  await pin.getByRole('button',{ name: 'Save stop location' }).click();
  const added = page.getByRole('status').filter({ hasText: 'Added our breakfast spot' });
  await expect(added).toBeVisible();
  const saveRequest = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/journeys');
  await page.getByRole('button',{ name: 'Save Draft',exact: true }).click();
  const payload = (await saveRequest).postDataJSON();
  expect(payload.destination_name).toBe('Kerala');
  expect(payload.stops[0]).toMatchObject({ name: 'our breakfast spot',latitude: 8.75,longitude: 76.72,mapbox_place_id: null });
  expect(JSON.stringify(payload)).not.toContain('Mapbox Cafe Name');
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' }).first()).toBeVisible();
  await page.getByRole('button',{ name: 'Remove our breakfast spot' }).click();
  await expect(added).toHaveCount(0);
});
