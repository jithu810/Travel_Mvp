// The thin loading bar at the top of the page. It runs while the router opens a page, and stays while that
// page's loading screen is showing.
export type ProgressState = 'idle' | 'running' | 'done';

/** A page change that never arrives, such as a redirect back to the same page, must not leave the bar running. */
const GIVE_UP_MS = 15_000;
/** Matches the fill and fade in globals.css. */
const FADE_MS = 400;

let state: ProgressState = 'idle', page = '', moving = false, holds = 0;
let giveUp: ReturnType<typeof setTimeout> | undefined, rest: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const keyOf = (pathname: string, search: string) => `${pathname}?${new URLSearchParams(search)}`;

function show(next: ProgressState) {
  if (state === next) return;
  state = next;
  listeners.forEach(listener => listener());
}
function update() {
  if (moving || holds > 0) { clearTimeout(rest); show('running'); }
  else if (state === 'running') { show('done'); rest = setTimeout(() => show('idle'), FADE_MS); }
}

/** The router began to open `url`. Moving within the page (a #link), or back to it, needs no bar. */
export function startProgress(url: string) {
  const target = new URL(url, window.location.href);
  clearTimeout(giveUp);
  moving = keyOf(target.pathname, target.search) !== page;
  if (moving) giveUp = setTimeout(() => { moving = false; update(); }, GIVE_UP_MS);
  update();
}
/** The address changed: the page, or its loading screen, is on screen. */
export function arriveAt(pathname: string, search: string) {
  page = keyOf(pathname, search);
  clearTimeout(giveUp);
  moving = false;
  update();
}
/** A loading screen is showing. Returns the release for when it goes away. */
export function holdProgress() {
  holds++;
  update();
  return () => { holds--; update(); };
}

export const progressState = () => state;
export function subscribeProgress(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
