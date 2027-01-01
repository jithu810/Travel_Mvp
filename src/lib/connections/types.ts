export type BuddyItem = {
  id: string; // notification id
  person: { id: string; username: string | null; displayName: string };
  requestId: string;
  revision: number;
  status: "pending" | "accepted" | "declined" | "cancelled" | "removed";
  kind: "friend_request" | "friend_accepted";
  readAt: string | null;
  createdAt: string;
};
// Welcome and announcement notifications come from the app itself: no person and nothing to answer.
export type AppItem = {
  id: string;
  person: null;
  kind: "welcome" | "announcement";
  title: string;
  body: string;
  link: string | null; // judged by links.ts
  readAt: string | null;
  createdAt: string;
};
export type InboxItem = BuddyItem | AppItem;
export type InboxPage = { items: InboxItem[]; nextCursor: string | null };
export type InboxAction = "accept" | "decline" | "read";
export type InboxCommand =
  | { action: "accept" | "decline"; peerId: string; requestId: string; expectedRevision: number }
  | { action: "read"; notificationIds: string[] };
export type InboxWriteResult = "applied" | "unchanged" | "gone";
export type InboxPort = {
  unread(signal: AbortSignal): Promise<number>;
  list(cursor: string | null, signal: AbortSignal): Promise<InboxPage>;
  write(command: InboxCommand, signal: AbortSignal): Promise<InboxWriteResult>;
};
export type InboxSnapshot = {
  ready: boolean; // summary confirmed
  loading: boolean;
  listLoading: boolean;
  busy: InboxAction | null;
  uncertain: boolean;
  error: string | null;
  listError: string | null;
  message: string | null;
  items: readonly InboxItem[];
  nextCursor: string | null;
};
