/** What the phone Create screen's Buddy says and shows, as in the mobile app. */
/** Set after a save, so the drafts list on /create is read again. */
export const draftList = { stale: false };
export const travelerTypes = ['solo', 'couple', 'friends', 'family'] as const;
export type Traveler = (typeof travelerTypes)[number] | '';
export type CreateGuide = { traveler: Traveler; days: string; saving: boolean };
// Feet and radius are where the drawn groups meet the globe's curve, in sheet pixels.
export const partySheet = { width: 1392, height: 1494, cellWidth: 348, cellHeight: 166, frames: 4, feet: 130, radius: 189 } as const;

// Rows: Buddy waving, the four groups standing, then the four groups walking.
export function partyFrame({ traveler, saving }: CreateGuide, turning: boolean) {
  const index = travelerTypes.findIndex(type => type === traveler);
  if (turning) return { row: 5 + Math.max(0, index), fps: saving ? 6 : 3 };
  return { row: index + 1, fps: 2 };
}

export function guideLine({ traveler, days, saving }: CreateGuide) {
  if (saving) return 'Let’s go!';
  if (!traveler) return 'Who’s coming with you?';
  const count = Number(days);
  return Number.isInteger(count) && count > 1 && count <= 365 ? `${count} days, sounds great!` : 'How many days?';
}

/** "Journey N" with the lowest N no draft uses; "New journey" when the drafts are unknown. */
export function nextAutomaticTitle(titles: readonly string[] | null) {
  if (!titles) return 'New journey';
  const used = new Set(titles);
  let number = 1;
  while (used.has(`Journey ${number}`)) number++;
  return `Journey ${number}`;
}
