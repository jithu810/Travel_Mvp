import { orderedStops } from './map-data';
import type { JourneyStop } from './types';

// "Pick stops for this trip": choices live on the page and in the Travel Mode link, never in the account.
export type Selection = { decisions: Record<string, boolean>; cursor: number };
export const emptySelection: Selection = { decisions: {}, cursor: 0 };

export function decide(state: Selection, stops: JourneyStop[], keep: boolean): Selection {
  const stop = stops[state.cursor];
  return stop ? { decisions: { ...state.decisions, [stop.id]: keep }, cursor: state.cursor + 1 } : state;
}
export function undo(state: Selection, stops: JourneyStop[]): Selection {
  const last = stops[state.cursor - 1];
  if (!last) return state;
  const decisions = { ...state.decisions };
  delete decisions[last.id];
  return { decisions, cursor: state.cursor - 1 };
}

/** The Travel Mode address. All stops need no list, so it is the same trip as Start Journey. */
export function travelHref(journeyId: string, stopIds: string[], total: number) {
  const path = `/travel/${encodeURIComponent(journeyId)}`;
  return stopIds.length === total ? path : `${path}?stops=${stopIds.map(encodeURIComponent).join(',')}`;
}
/** The stops named in a Travel Mode address, in the creator's order; null when it names none. Unknown ids are left out. */
export function stopsFromLink(stops: JourneyStop[], value: string | string[] | undefined) {
  if (value === undefined) return null;
  const ids = new Set((Array.isArray(value) ? value : [value]).flatMap(part => part.split(',')).filter(Boolean));
  const picked = orderedStops(stops).filter(stop => ids.has(stop.id));
  return { picked, missing: ids.size - picked.length };
}
