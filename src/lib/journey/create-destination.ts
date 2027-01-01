/** Destination, title and readiness rules of the phone editor, as in the mobile app. */
import { getDestination } from '@/lib/discovery/destinations';
import { validateJourney, type EditorStop, type JourneyInput } from './editor';
import { hasCoordinates } from './map-data';

const noDestination = { destination_slug: null, destination_name: null, destination_latitude: null, destination_longitude: null };

// Must satisfy the slug rule in validateJourney: lower-case words joined by single hyphens, at most 200 characters.
export function destinationSlug(name: string) {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').slice(0, 200).replace(/^-|-$/g, '') || 'destination';
}

export function destinationName(journey: JourneyInput) {
  return journey.destination_name ?? getDestination(journey.destination_slug || '')?.name ?? '';
}

export function suggestedTitle(name: string) { return `${name} journey`.slice(0, 200); }

export function isAutomaticTitle(journey: JourneyInput) {
  const name = destinationName(journey);
  return /^Journey [1-9]\d*$/.test(journey.title) || journey.title === 'New journey' || (!!name && journey.title === suggestedTitle(name));
}

/** Takes a missing destination from the first located, named stop. An existing one is never replaced. */
export function fillDestination(journey: JourneyInput): JourneyInput {
  if (journey.destination_name || journey.destination_slug) return journey;
  const stop = journey.stops.find(item => hasCoordinates(item) && item.name.trim());
  if (!stop) return journey;
  const name = stop.name.trim();
  return { ...journey, title: isAutomaticTitle(journey) ? suggestedTitle(name) : journey.title, destination_slug: destinationSlug(name), destination_name: name, destination_latitude: stop.latitude, destination_longitude: stop.longitude };
}

/** What the user picked (point) or typed (name) as the destination. Unknown for anything loaded from a saved journey. */
export type DestinationOrigin = { point?: { latitude: number; longitude: number }; name?: string };

/** Published coordinates are public: a destination must not keep the point of a stop that was removed or moved.
 * A catalogue destination or a picked one stays. Otherwise its name goes with the stop, unless the user typed it:
 * a saved name cannot be told apart from a stop's earlier name. */
export function releaseDestination(before: JourneyInput, after: JourneyInput, origin: DestinationOrigin = {}): JourneyInput {
  return releaseTitle(before, releasePlace(before, after, origin));
}

/** A title suggested from a removed stop goes with it, also when the destination has changed since. */
function releaseTitle(before: JourneyInput, after: JourneyInput): JourneyInput {
  const named = (stop: EditorStop) => !!stop.name.trim() && suggestedTitle(stop.name.trim()) === after.title;
  const place = destinationName(after);
  if (after.title !== before.title || after.title === (place && suggestedTitle(place)) || after.stops.some(named)) return after;
  if (!before.stops.some(stop => named(stop) && !after.stops.some(item => item.id === stop.id))) return after;
  return { ...after, title: place ? suggestedTitle(place) : 'New journey' };
}

function releasePlace(before: JourneyInput, after: JourneyInput, origin: DestinationOrigin): JourneyInput {
  const { destination_name: name, destination_latitude: latitude, destination_longitude: longitude } = after;
  if (name == null || latitude == null || longitude == null) return after;
  const here = (stop: EditorStop) => stop.latitude === latitude && stop.longitude === longitude;
  const left = before.stops.filter(here);
  if (!left.length || after.stops.some(here)) return after;
  const catalogue = getDestination(after.destination_slug || '');
  if ((catalogue?.name === name && catalogue.latitude === latitude && catalogue.longitude === longitude) || (origin.point?.latitude === latitude && origin.point.longitude === longitude)) return after;
  const title = after.title === suggestedTitle(name) ? 'New journey' : after.title;
  const next = fillDestination({ ...after, ...noDestination, title });
  if (next.destination_name == null || origin.name !== name) return next;
  return { ...after, destination_latitude: next.destination_latitude, destination_longitude: next.destination_longitude };
}

export function resequence(stops: EditorStop[]) { return stops.map((stop, index) => ({ ...stop, sequence: index + 1 })); }

/** True within about 25 m. */
export function isNearStop(a: EditorStop, b: EditorStop) {
  if (!hasCoordinates(a) || !hasCoordinates(b)) return false;
  const radians = Math.PI / 180;
  const h = Math.sin((b.latitude - a.latitude) * radians / 2) ** 2 + Math.cos(a.latitude * radians) * Math.cos(b.latitude * radians) * Math.sin((b.longitude - a.longitude) * radians / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h))) <= 25;
}

export function durationIssue(journey: JourneyInput) {
  if (!Number.isInteger(journey.duration_days) || journey.duration_days < 1 || journey.duration_days > 365) return 'Duration must be 1–365 days.';
  const index = journey.stops.findIndex(stop => stop.day_number !== null && stop.day_number > journey.duration_days);
  if (index < 0) return null;
  const day = journey.stops[index].day_number;
  return `Stop ${index + 1} is on Day ${day}. Keep the duration at least ${day} days, or change that stop’s day.`;
}

/** Why the journey cannot be published yet, or null. */
export function publicationIssue(journey: JourneyInput) {
  if (!journey.stops.length) return 'Add at least one stop before publishing.';
  const unnamed = journey.stops.findIndex(stop => !stop.name.trim());
  if (unnamed >= 0) return `Name stop ${unnamed + 1} before publishing.`;
  const unlocated = journey.stops.findIndex(stop => !hasCoordinates(stop));
  if (unlocated >= 0) return `Add a location to stop ${unlocated + 1} (${journey.stops[unlocated].name}) before publishing.`;
  return durationIssue(journey) ?? validateJourney({ ...journey, status: 'published' });
}
