// Same rule as the mobile app (travel-mvp-mobile/src/lib/profile/badge.ts):
// level by published journeys OR total stops, whichever reaches the higher tier.
const tiers = [
  { journeys: 10, stops: 50, label: 'Globetrotter' },
  { journeys: 5, stops: 20, label: 'Trailblazer' },
  { journeys: 2, stops: 5, label: 'Explorer' },
];

export function travellerLevel(journeys: { stops: unknown[] }[]) {
  const stops = journeys.reduce((sum, journey) => sum + journey.stops.length, 0);
  return tiers.find(tier => journeys.length >= tier.journeys || stops >= tier.stops)?.label || 'New Explorer';
}
