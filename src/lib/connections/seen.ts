// Decides when an unread row counts as seen: on screen for a moment while the page is in front. Same rule as the mobile app.
export const SEEN_MS = 1500;
const MAX_IDS = 50; // The server's limit for one call.

export function createSeenTracker(dwellMs = SEEN_MS) {
  let active = false, ready = false, unread = new Set<string>(), save: (ids: string[]) => void = () => {};
  const visible = new Set<string>();
  // Rows that came on screen together share one timer, and so one save.
  const pending = new Map<string, object>();
  // Seen and waiting for the list to be ready; then handed over, so a failed save is not repeated until the page comes back.
  const seen = new Set<string>(), sent = new Set<string>();
  const counts = (id: string) => active && visible.has(id) && unread.has(id);

  function flush() {
    if (!active || !ready) return;
    const ids = [...seen].filter(id => unread.has(id));
    seen.clear();
    ids.forEach(id => sent.add(id));
    for (let start = 0; start < ids.length; start += MAX_IDS) save(ids.slice(start, start + MAX_IDS));
  }
  function watch() {
    [...pending.keys()].forEach(id => { if (!counts(id)) pending.delete(id); });
    const fresh = [...visible].filter(id => counts(id) && !pending.has(id) && !seen.has(id) && !sent.has(id));
    if (fresh.length) {
      const batch = {};
      fresh.forEach(id => pending.set(id, batch));
      setTimeout(() => {
        fresh.forEach(id => { if (pending.get(id) === batch) { pending.delete(id); seen.add(id); } });
        flush();
      }, dwellMs);
    }
    flush();
  }
  return {
    /** False while the page is in the background or closed. */
    setActive(value: boolean) {
      active = value;
      if (!value) { seen.clear(); sent.clear(); }
      watch();
    },
    update(list: { ready: boolean; unread: string[]; save: (ids: string[]) => void }) {
      ready = list.ready; unread = new Set(list.unread); save = list.save;
      watch();
    },
    visible(changes: { id: string; onScreen: boolean }[]) {
      changes.forEach(({ id, onScreen }) => { if (onScreen) visible.add(id); else visible.delete(id); });
      watch();
    },
  };
}
