// Swiping from one search result to the next on phones. The order of the results stays in this browser tab;
// the address only says that the journey was opened from Search, so a shared link or Home never pages.
const KEY = 'journey-search-results', HINT = 'journey-search-hint';
export type Step = 1 | -1;
export type SearchPlace = { previous: string | null; next: string | null };

let arrival: { id: string; step: Step } | null = null;

export const searchResultHref = (id: string) => `/journey/${encodeURIComponent(id)}?from=search`;

export function rememberResults(ids: string[]) {
  arrival = null;
  try { sessionStorage.setItem(KEY, JSON.stringify(ids)); } catch { /* Storage is off: journeys open without swiping. */ }
}

/** The journeys before and after this one, or null when it is not one of the remembered results. */
export function placeInResults(id: string): SearchPlace | null {
  try {
    const ids: unknown = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (!Array.isArray(ids) || ids.length < 2 || !ids.every(item => typeof item === 'string')) return null;
    const index = ids.indexOf(id);
    return index < 0 ? null : { previous: ids[index - 1] ?? null, next: ids[index + 1] ?? null };
  } catch { return null; }
}

/** The swipe guide shows once per tab. */
export function takeHint() {
  try {
    if (sessionStorage.getItem(HINT)) return false;
    sessionStorage.setItem(HINT, '1');
    return true;
  } catch { return false; }
}

// Lets the journey that opens slide in from the side the swipe came from.
export const setArrival = (id: string, step: Step) => { arrival = { id, step }; };
export const arrivalOf = (id: string) => arrival?.id === id ? arrival.step : null;
export const clearArrival = (id: string) => { if (arrival?.id === id) arrival = null; };
