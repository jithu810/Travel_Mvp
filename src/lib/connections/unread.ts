import { getSupabaseConfig } from "@/lib/env";
import { createInboxPort } from "./queries";

// One shared unread count for the notification badges. Fail-soft: any error leaves the last value.
export type UnreadSnapshot = { userId: string; count: number } | null;

export function createUnreadStore(options: {
  read: (userId: string, signal: AbortSignal) => Promise<number>;
  configured?: () => boolean;
  now?: () => number;
  timeoutMs?: number;
}) {
  const { read, configured = () => true, now = Date.now, timeoutMs = 15000 } = options;
  let current: UnreadSnapshot = null;
  let owner: string | null = null;
  const listeners = new Set<() => void>();
  const attempts = new Map<string, number>();
  const reading = new Map<string, AbortController>();

  const emit = () => listeners.forEach(listener => listener());
  const valid = (count: number) => Number.isSafeInteger(count) && count >= 0;
  function set(userId: string, count: number) {
    if (current?.userId === userId && current.count === count) return;
    current = { userId, count };
    emit();
  }
  // A read that is no longer in the map is stale and its result is dropped.
  function cancel(userId: string) {
    reading.get(userId)?.abort();
    reading.delete(userId);
  }
  async function run(userId: string, controller: AbortController) {
    const timer = setTimeout(() => cancel(userId), timeoutMs);
    controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    try {
      const count = await read(userId, controller.signal);
      if (reading.get(userId) === controller && owner === userId && valid(count)) set(userId, count);
    } catch {
      // No new count when it can't be read.
    } finally {
      clearTimeout(timer);
      if (reading.get(userId) === controller) reading.delete(userId);
    }
  }

  return {
    subscribeUnread(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getUnreadSnapshot: () => current,
    getServerUnreadSnapshot: (): UnreadSnapshot => null,
    refreshUnread(userId: string) {
      if (!userId || !configured()) return;
      owner = userId;
      const last = attempts.get(userId);
      if (reading.has(userId) || (last !== undefined && now() - last < 30000)) return;
      attempts.set(userId, now());
      const controller = new AbortController();
      reading.set(userId, controller);
      void run(userId, controller);
    },
    publishUnread(userId: string, count: number) {
      if (!userId || !valid(count)) return;
      owner = userId;
      cancel(userId);
      set(userId, count);
    },
    expireUnread(userId: string) {
      cancel(userId);
      attempts.delete(userId);
    },
    clearUnread() {
      owner = null;
      [...reading.keys()].forEach(cancel);
      attempts.clear();
      if (!current) return;
      current = null;
      emit();
    },
  };
}

export const {
  subscribeUnread, getUnreadSnapshot, getServerUnreadSnapshot, refreshUnread, publishUnread, expireUnread, clearUnread,
} = createUnreadStore({
  read: (userId, signal) => createInboxPort(userId).unread(signal),
  configured: () => getSupabaseConfig() !== null,
});
