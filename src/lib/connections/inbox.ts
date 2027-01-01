import type { InboxAction, InboxCommand, InboxItem, InboxPort, InboxSnapshot } from "./types";

export type InboxController = {
  getSnapshot(): InboxSnapshot;
  subscribe(listener: () => void): () => void;
  start(): void; // restartable (effect setup)
  stop(): void; // aborts and clears (effect cleanup)
  reload(): Promise<void>; // summary + list; the way out of `uncertain` or `error`
  revalidate(): Promise<void>; // tab visible again: re-read summary, reload list only if the count changed
  more(): Promise<void>;
  retryList(): Promise<void>;
  act(item: InboxItem, action: InboxAction): Promise<void>;
  markSeen(ids: string[]): Promise<void>; // quiet "read" for rows that were on screen: no message, no reload
};

export const initialInboxSnapshot: InboxSnapshot = {
  ready: false, loading: false, listLoading: false, busy: null, uncertain: false,
  error: null, listError: null, message: null, items: [], nextCursor: null,
};

const summaryFailed = "Couldn’t check notifications. Please retry.";
const listFailed = "Couldn’t load notifications. Please retry.";
const unconfirmed = "The update couldn’t be confirmed. It may have reached the server. Retry to check before changing anything.";
const applied: Record<InboxAction, string> = { accept: "Request accepted.", decline: "Request declined.", read: "Marked as read." };

export function createInboxController(port: InboxPort, userId: string,
  options: { timeoutMs?: number; onUnread?: (count: number) => void; onExpire?: () => void } = {}): InboxController {
  const { timeoutMs = 15000, onUnread, onExpire } = options;
  let snapshot = initialInboxSnapshot;
  let active = false, generation = 0, listVersion = 0, revalidating = false;
  let unread: number | null = null;
  let failedCursor: string | null = null;
  const listeners = new Set<() => void>(), pending = new Set<AbortController>();

  const emit = () => listeners.forEach(listener => listener());
  function publish(update: Partial<InboxSnapshot>) {
    if (!active) return;
    snapshot = { ...snapshot, ...update };
    emit();
  }
  const current = (version: number) => active && generation === version;
  function invalidate() {
    generation++;
    listVersion++;
    revalidating = false;
    pending.forEach(controller => controller.abort());
    pending.clear();
  }
  // Settles on timeout or abort even if the port ignores the signal.
  async function request<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    pending.add(controller);
    const aborted = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(new Error("Request cancelled.")), { once: true });
    });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try { return await Promise.race([operation(controller.signal), aborted]); }
    finally {
      clearTimeout(timer);
      pending.delete(controller);
    }
  }
  function confirm(count: number) {
    unread = count;
    onUnread?.(count);
  }

  async function loadList(cursor: string | null) {
    const version = generation, list = ++listVersion;
    publish({ listLoading: true, listError: null });
    try {
      const page = await request(signal => port.list(cursor, signal));
      if (!current(version) || list !== listVersion) return;
      const items = cursor === null ? page.items
        : [...new Map([...snapshot.items, ...page.items].map(item => [item.id, item])).values()];
      publish({ items, nextCursor: page.nextCursor, listLoading: false });
    } catch {
      if (!current(version) || list !== listVersion) return;
      failedCursor = cursor;
      publish({ listLoading: false, listError: listFailed });
    }
  }

  async function reload() {
    if (!active || snapshot.busy || snapshot.loading) return;
    invalidate();
    const version = generation;
    publish({ ready: false, loading: true, listLoading: false, error: null, listError: null, message: null, items: [], nextCursor: null });
    let count: number;
    try { count = await request(signal => port.unread(signal)); }
    catch {
      if (current(version)) publish({ loading: false, error: summaryFailed });
      return;
    }
    if (!current(version)) return;
    publish({ ready: true, loading: false, uncertain: false });
    confirm(count);
    if (current(version)) await loadList(null);
  }

  async function revalidate() {
    if (!active || revalidating || !snapshot.ready || snapshot.busy || snapshot.loading || snapshot.listLoading || snapshot.uncertain) return;
    const version = generation;
    revalidating = true;
    try {
      const count = await request(signal => port.unread(signal));
      if (!current(version)) return;
      const changed = count !== unread;
      confirm(count);
      if (changed && current(version)) await loadList(null);
    } catch {
      // A background check: what is on screen stays.
    } finally {
      if (current(version)) revalidating = false;
    }
  }

  async function act(item: InboxItem, action: InboxAction) {
    if (!active || !snapshot.ready || snapshot.loading || snapshot.listLoading || snapshot.busy || snapshot.uncertain || snapshot.listError) return;
    const row = snapshot.items.find(value => value.id === item.id);
    if (!row) return;
    let command: InboxCommand;
    if (action === "read") {
      if (row.readAt !== null) return;
      command = { action, notificationIds: [row.id] };
    } else {
      if (row.person === null || item.person === null || row.revision !== item.revision
        || row.kind !== "friend_request" || row.status !== "pending" || row.person.id === userId) return;
      command = { action, peerId: row.person.id, requestId: row.requestId, expectedRevision: row.revision };
    }
    invalidate();
    const version = generation;
    publish({ busy: action, error: null, message: null });

    let result;
    try { result = await request(signal => port.write(command, signal)); }
    catch {
      if (!current(version)) return;
      publish({ ready: false, busy: null, uncertain: true, error: unconfirmed, items: [], nextCursor: null });
      onExpire?.();
      return;
    }
    if (!current(version)) return;
    // A decline looks the same as a request that had already ended, so its message waits for the reloaded row.
    const message = result === "applied" && action !== "decline" ? applied[action] : null;
    let count: number;
    try { count = await request(signal => port.unread(signal)); }
    catch {
      if (!current(version)) return;
      publish({ ready: false, busy: null, error: summaryFailed, message, items: [], nextCursor: null });
      onExpire?.();
      return;
    }
    if (!current(version)) return;
    publish({ busy: null, message });
    confirm(count);
    if (current(version)) await loadList(null);
    if (action === "decline" && current(version) && snapshot.items.some(value => value.id === row.id && value.person !== null && value.status === "declined")) publish({ message: applied.decline });
  }

  async function markSeen(ids: string[]) {
    if (!active || !snapshot.ready || snapshot.busy || snapshot.loading || snapshot.uncertain || !ids.length) return;
    const version = generation;
    try {
      await request(signal => port.write({ action: "read", notificationIds: ids }, signal));
      if (!current(version)) return;
      const readAt = new Date().toISOString(), done = new Set(ids);
      publish({ items: snapshot.items.map(item => done.has(item.id) && item.readAt === null ? { ...item, readAt } : item) });
      const count = await request(signal => port.unread(signal));
      if (current(version)) confirm(count);
    } catch {
      // Nothing was asked for, so nothing is reported. The badge is read again on the next page.
      if (current(version)) onExpire?.();
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start() {
      if (active) return;
      active = true;
      void reload();
    },
    stop() {
      if (!active) return;
      const writing = snapshot.busy !== null;
      active = false;
      invalidate();
      unread = null;
      snapshot = initialInboxSnapshot;
      emit();
      if (writing) onExpire?.();
    },
    reload,
    revalidate,
    async more() {
      const { ready, loading, listLoading, busy, uncertain, listError, nextCursor } = snapshot;
      // After a failed first page the rows and cursor on screen are old: retry that page first.
      if (!active || !ready || loading || listLoading || busy || uncertain || !nextCursor || (listError && failedCursor === null)) return;
      await loadList(nextCursor);
    },
    async retryList() {
      if (!active || !snapshot.listError || snapshot.listLoading || snapshot.busy) return;
      await loadList(failedCursor);
    },
    act,
    markSeen,
  };
}
