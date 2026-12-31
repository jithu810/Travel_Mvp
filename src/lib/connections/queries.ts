import { isJourneyId } from "@/lib/journey/lineage";
import { createClient } from "@/lib/supabase/client";
import type { InboxItem, InboxPage, InboxPort } from "./types";

const loadFailed = "Couldn’t load notifications. Please retry.";
const writeUnconfirmed = "The update couldn’t be confirmed. Refresh before trying again.";
const signIn = "Sign in to see notifications.";

const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const revision = (value: unknown): value is number => count(value) && value > 0;
const date = (value: unknown): value is string => typeof value === "string" && value.length <= 64 && Number.isFinite(Date.parse(value));
const cursorValue = (value: unknown): value is string | null => value === null || (typeof value === "string" && value.length <= 512);

function summary(value: unknown, targetId: string) {
  const row = object(value);
  if (!row || row.targetId !== targetId
    || !["none", "incoming", "outgoing", "friends"].includes(row.friendStatus as string)
    || !(row.requestId === null || isJourneyId(row.requestId))
    || !(row.requestRevision === null || revision(row.requestRevision))
    || (row.friendStatus === "none") !== (row.requestId === null)
    || (row.requestId === null) !== (row.requestRevision === null)
    || typeof row.following !== "boolean" || !count(row.followRevision)
    || !count(row.friendsCount) || !count(row.followingCount) || !count(row.unreadCount)) return null;
  return { friendStatus: row.friendStatus as string, requestId: row.requestId, unreadCount: row.unreadCount };
}

function item(value: unknown): InboxItem | null {
  const row = object(value), person = object(row?.person);
  if (!row || !person || !isJourneyId(row.id) || !isJourneyId(person.id)
    || !(person.username === null || (typeof person.username === "string" && /^[a-zA-Z0-9_]{3,30}$/.test(person.username)))
    || typeof person.displayName !== "string"
    || !isJourneyId(row.requestId) || !revision(row.revision)
    || !["pending", "accepted", "declined", "cancelled", "removed"].includes(row.status as string)
    || !["friend_request", "friend_accepted"].includes(row.kind as string)
    || !(row.readAt === null || date(row.readAt)) || !date(row.createdAt)) return null;
  // Shortened, not rejected: one long name must not hide the whole inbox. Counted in characters, as the database does.
  const displayName = Array.from(person.displayName.trim()).slice(0, 100).join("");
  return {
    id: row.id,
    person: { id: person.id, username: person.username, displayName: displayName || person.username || "Traveler" },
    requestId: row.requestId, revision: row.revision, status: row.status as InboxItem["status"],
    kind: row.kind as InboxItem["kind"], readAt: row.readAt, createdAt: row.createdAt,
  };
}

function inboxPage(value: unknown): InboxPage | null {
  const row = object(value);
  if (!row || !Array.isArray(row.items) || row.items.length > 50 || !cursorValue(row.nextCursor)) return null;
  const items: InboxItem[] = [];
  const ids = new Set<string>();
  for (const value of row.items) {
    const next = item(value);
    if (!next || ids.has(next.id)) return null;
    ids.add(next.id);
    items.push(next);
  }
  return { items, nextCursor: row.nextCursor };
}

export function createInboxPort(userId: string): InboxPort {
  // The token is pinned to each call, so an account switch mid-call can't send it as someone else.
  async function authorize(signal: AbortSignal) {
    if (!isJourneyId(userId)) throw new Error(signIn);
    const client = createClient();
    const { data: { session }, error } = await client.auth.getSession();
    // A call that already timed out must not be sent late.
    signal.throwIfAborted();
    if (error || !session || session.user.id !== userId) throw new Error(signIn);
    return { client, authorization: `Bearer ${session.access_token}` };
  }

  return {
    async unread(signal) {
      const { client, authorization } = await authorize(signal);
      const { data, error } = await client.rpc("get_profile_connections", { target_id: userId })
        .setHeader("Authorization", authorization).abortSignal(signal);
      const value = error ? null : summary(data, userId);
      if (!value) throw new Error(loadFailed);
      return value.unreadCount;
    },
    async list(cursor, signal) {
      if (!cursorValue(cursor)) throw new Error(loadFailed);
      const { client, authorization } = await authorize(signal);
      const { data, error } = await client.rpc("list_profile_connections", { collection: "inbox", cursor, page_limit: 20 })
        .setHeader("Authorization", authorization).abortSignal(signal);
      const value = error ? null : inboxPage(data);
      if (!value) throw new Error(loadFailed);
      return value;
    },
    async write(command, signal) {
      const read = command.action === "read";
      if (read ? !isJourneyId(command.notificationId)
        : !isJourneyId(command.peerId) || !isJourneyId(command.requestId) || !revision(command.expectedRevision)) throw new Error(writeUnconfirmed);
      const targetId = command.action === "read" ? userId : command.peerId;
      const args = command.action === "read"
        ? { target_id: targetId, action: command.action, notification_ids: [command.notificationId] }
        : { target_id: targetId, action: command.action, request_id: command.requestId, expected_revision: command.expectedRevision };
      const { client, authorization } = await authorize(signal);
      const { data, error } = await client.rpc("mutate_profile_connection", args)
        .setHeader("Authorization", authorization).abortSignal(signal);
      if (error) {
        if (read && error.code === "42501" && error.message === "Notification unavailable") return "gone";
        throw new Error(writeUnconfirmed);
      }
      const value = summary(data, targetId);
      if (!value) throw new Error(writeUnconfirmed);
      if (command.action === "read") return "applied";
      // The server can succeed without changing anything (already handled, or a blocked pair).
      const applied = command.action === "accept"
        ? value.friendStatus === "friends" && value.requestId === command.requestId
        : value.friendStatus === "none";
      return applied ? "applied" : "unchanged";
    },
  };
}
