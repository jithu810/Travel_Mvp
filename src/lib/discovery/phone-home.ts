import type { ExploreJourney } from './explore-types';

/** The few public fields the phone Home needs, so the full journeys are not sent to the browser twice. */
export type PhoneJourney = {
  id: string; title: string; destination: string; creator: string; cover: string;
  days: number; stops: number; likes: number; places: { id: string; name: string; coordinates: [number, number] }[];
};

export function phoneJourney(journey: ExploreJourney): PhoneJourney {
  const places = journey.mapStops.flatMap(stop => stop.coordinates ? [{ id: stop.id, name: stop.name, coordinates: stop.coordinates }] : []);
  return {
    id: journey.id, title: journey.title, destination: journey.destinationName, creator: journey.creatorName, cover: journey.coverImage,
    days: journey.durationDays, stops: journey.stops.length, likes: journey.likes,
    places: places.length ? places : journey.coordinates ? [{ id: journey.id, name: journey.destinationName, coordinates: journey.coordinates }] : [],
  };
}

export function journeyFacts({ days, stops }: Pick<PhoneJourney, 'days' | 'stops'>) {
  return [days > 0 ? `${days} ${days === 1 ? 'day' : 'days'}` : '', `${stops} ${stops === 1 ? 'stop' : 'stops'}`].filter(Boolean).join(', ');
}

// Same looping wheel as the mobile app (travel-mvp-mobile/src/lib/discovery/arc-carousel.ts):
// an odd number of copies, with the view kept in the middle one.
export function arcCopies(count: number) {
  if (count < 2) return 1;
  const copies = Math.max(3, Math.ceil(24 / count));
  return copies % 2 ? copies : copies + 1;
}
export function arcMiddle(count: number) { return Math.floor(arcCopies(count) / 2) * count; }

export type SheetSize = 'peek' | 'collapsed' | 'expanded';
/** Sheet heights in pixels; `clearance` is the space the bottom menu and Create bar need. */
export function sheetHeights(height: number, clearance: number, top: number): Record<SheetSize, number> {
  const space = Math.max(44, height - clearance - top);
  const collapsed = Math.min(space, 266);
  return { peek: 44 + clearance, collapsed: collapsed + clearance, expanded: Math.max(collapsed, space - 24) + clearance };
}
export function nearestSheet(heights: Record<SheetSize, number>, value: number): SheetSize {
  return (['peek', 'collapsed', 'expanded'] as const).reduce((best, size) => Math.abs(heights[size] - value) < Math.abs(heights[best] - value) ? size : best);
}
