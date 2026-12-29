import { expect, type Page } from '@playwright/test';
import { getDestination } from '../../src/lib/discovery/destinations';
export async function selectEditorDestination(page: Page, slug: string) {
  const place = getDestination(slug)!;
  await page.route(url => url.pathname.endsWith('/search/geocode/v6/forward') && !!url.searchParams.get('types'), route => route.fulfill({ json: { features: [{ id: `destination-${slug}`, geometry: { coordinates: [place.longitude, place.latitude] }, properties: { name: place.name, full_address: place.name, feature_type: 'place' } }] } }));
  await page.getByRole('combobox', { name: 'Destination', exact: true }).fill(place.name);
  // Own-catalog matches are listed first and saved directly with the catalog slug.
  await page.getByRole('option', { name: `${place.name}, ${place.region}`, exact: true }).click();
  await expect(page.getByText(`Selected destination: ${place.name}`, { exact: false })).toBeVisible();
}

// Mapbox-only destination: choosing the result opens the pin dialog; the saved name is the typed text.
export async function selectMapboxDestination(page: Page, typed: string, optionName: RegExp, pin: { latitude: number; longitude: number }) {
  await page.getByRole('combobox', { name: 'Destination', exact: true }).fill(typed);
  await page.getByRole('option', { name: optionName }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose destination location' });
  await expect(dialog.getByLabel('Destination name')).toHaveValue(typed);
  await dialog.getByLabel('Pin latitude').fill(String(pin.latitude));
  await dialog.getByLabel('Pin longitude').fill(String(pin.longitude));
  await dialog.getByRole('button', { name: 'Save destination' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(`Selected destination: ${typed}`, { exact: false })).toBeVisible();
}
