import { expect, test } from '@playwright/test';
import { createInboxController, initialInboxSnapshot } from '../../src/lib/connections/inbox';
import { createInboxPort } from '../../src/lib/connections/queries';
import { notificationLink } from '../../src/lib/connections/links';
import { createSeenTracker } from '../../src/lib/connections/seen';
import { dayGroup, timeAgo } from '../../src/lib/connections/time-ago';
import { createUnreadStore } from '../../src/lib/connections/unread';
import type { AppItem, BuddyItem, InboxCommand, InboxPage, InboxPort, InboxWriteResult } from '../../src/lib/connections/types';
import { safeNext } from '../../src/lib/auth/redirect';

// Plain Node tests: no browser, so one project is enough.
test.beforeEach(({}, info) => { test.skip(info.project.name !== 'mobile', 'Node tests run once.'); });

const me = '10000000-0000-0000-0000-000000000001', peer = '10000000-0000-0000-0000-000000000002';
const uuid = (n: number) => `20000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const item = (n: number, patch: Partial<BuddyItem> = {}): BuddyItem => ({
  id: uuid(n), person: { id: peer, username: 'traveler_b', displayName: 'Test Traveler' }, requestId: uuid(1000 + n), revision: 1,
  status: 'pending', kind: 'friend_request', readAt: null, createdAt: '2026-12-01T10:00:00Z', ...patch,
});
const news = (n: number, patch: Partial<AppItem> = {}): AppItem => ({ id: uuid(n), person: null, kind: 'announcement', title: 'News', body: 'Something new.', link: null, readAt: null, createdAt: '2026-12-01T10:00:00Z', ...patch });
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness(overrides: Partial<InboxPort> = {}, timeoutMs = 1000) {
  const state = { unread: 1, page: { items: [item(1)], nextCursor: null } as InboxPage, result: 'applied' as InboxWriteResult };
  const calls = { unread: 0, list: [] as (string | null)[], write: [] as InboxCommand[] };
  const counts: number[] = [];
  let expired = 0;
  const port: InboxPort = {
    async unread(signal) { calls.unread++; return overrides.unread ? overrides.unread(signal) : state.unread; },
    async list(cursor, signal) { calls.list.push(cursor); return overrides.list ? overrides.list(cursor, signal) : state.page; },
    async write(command, signal) { calls.write.push(command); return overrides.write ? overrides.write(command, signal) : state.result; },
  };
  const controller = createInboxController(port, me, { timeoutMs, onUnread: count => counts.push(count), onExpire: () => { expired++; } });
  return { controller, state, calls, counts, expired: () => expired, snap: () => controller.getSnapshot() };
}

test('a timed out write is uncertain and blocks writes until reload succeeds', async () => {
  let aborted = false;
  const h = harness({ write: (_command, signal) => new Promise<never>(() => { signal.addEventListener('abort', () => { aborted = true; }); }) }, 30);
  h.controller.start(); await tick();
  await h.controller.act(item(1), 'accept');
  expect(aborted).toBe(true);
  expect(h.snap()).toMatchObject({ uncertain: true, ready: false, busy: null, message: null, items: [], nextCursor: null });
  expect(h.snap().error).toContain('couldn’t be confirmed');
  expect(h.expired()).toBe(1);
  await h.controller.act(item(1), 'accept'); await h.controller.act(item(1), 'read'); await h.controller.revalidate(); await h.controller.more();
  expect(h.calls.write).toHaveLength(1);
  await h.controller.reload();
  expect(h.snap()).toMatchObject({ uncertain: false, ready: true, error: null });
  expect(h.snap().items).toHaveLength(1);
});

test('a reload that fails keeps an unconfirmed write uncertain', async () => {
  let down = false;
  const h = harness({ unread: async () => { if (down) throw new Error('down'); return 1; }, write: async () => { throw new Error('network'); } });
  h.controller.start(); await tick();
  down = true;
  await h.controller.act(item(1), 'decline');
  await h.controller.reload();
  expect(h.snap()).toMatchObject({ uncertain: true, ready: false });
  expect(h.snap().error).toBeTruthy();
});

test('a revision conflict (rejected write) is uncertain', async () => {
  const h = harness({ write: async () => { throw new Error('40001'); } });
  h.controller.start(); await tick();
  await h.controller.act(item(1), 'accept');
  expect(h.snap()).toMatchObject({ uncertain: true, message: null, items: [] });
  expect(h.expired()).toBe(1);
});

test('applied, unchanged and vanished writes reload the list with the right message', async () => {
  for (const [action, result, message] of [['accept', 'applied', 'Request accepted.'], ['decline', 'applied', 'Request declined.'], ['read', 'applied', 'Marked as read.'], ['accept', 'unchanged', null], ['decline', 'unchanged', null], ['read', 'gone', null]] as const) {
    const h = harness();
    h.controller.start(); await tick();
    h.state.result = result;
    h.state.page = { items: result === 'gone' ? [] : [item(1, { status: action === 'decline' && result === 'applied' ? 'declined' : 'cancelled' })], nextCursor: null };
    await h.controller.act(item(1), action);
    expect(h.snap(), `${action} ${result}`).toMatchObject({ message, error: null, listError: null, uncertain: false, busy: null });
    expect(h.calls.list).toEqual([null, null]);
    expect(h.snap().items).toEqual(h.state.page.items);
    expect(h.calls.write[0]).toEqual(action === 'read' ? { action, notificationIds: [uuid(1)] } : { action, peerId: peer, requestId: uuid(1001), expectedRevision: 1 });
    h.controller.stop();
  }
});

test('declining a request that had already ended shows no success message', async () => {
  const h = harness();
  h.controller.start(); await tick();
  h.state.page = { items: [item(1, { status: 'cancelled', revision: 2 })], nextCursor: null };
  await h.controller.act(item(1), 'decline'); // The server answers as if it was applied.
  expect(h.snap()).toMatchObject({ message: null, error: null, uncertain: false, busy: null });
  h.controller.stop();
});

test('one write at a time, and rows that are not actionable send nothing', async () => {
  const gate = deferred<InboxWriteResult>();
  const h = harness({ write: () => gate.promise });
  h.state.page = { items: [item(1), item(2, { status: 'accepted', readAt: '2026-12-02T00:00:00Z' }), item(3, { kind: 'friend_accepted', status: 'accepted' })], nextCursor: null };
  h.controller.start(); await tick();
  await h.controller.act(item(2), 'accept'); await h.controller.act(item(2), 'read'); await h.controller.act(item(3), 'decline');
  await h.controller.act(item(1, { revision: 2 }), 'accept'); await h.controller.act(item(99), 'read');
  expect(h.calls.write).toHaveLength(0);
  const first = h.controller.act(item(1), 'accept');
  await h.controller.act(item(1), 'decline'); await h.controller.act(item(3), 'read'); await h.controller.reload();
  expect(h.calls.write).toHaveLength(1);
  expect(h.snap().busy).toBe('accept');
  gate.resolve('applied'); await first;
  expect(h.snap().busy).toBeNull();
});

test('stop during a write publishes nothing afterwards and calls onExpire', async () => {
  for (const settle of ['resolve', 'reject'] as const) {
    const gate = deferred<InboxWriteResult>();
    let signal: AbortSignal | undefined;
    const h = harness({ write: (_command, s) => { signal = s; return gate.promise; } });
    h.controller.start(); await tick();
    const writing = h.controller.act(item(1), 'accept');
    h.controller.stop();
    expect(signal?.aborted).toBe(true);
    expect(h.expired()).toBe(1);
    let notified = 0;
    h.controller.subscribe(() => notified++);
    const counts = h.counts.length;
    if (settle === 'resolve') gate.resolve('applied'); else gate.reject(new Error('late'));
    await writing; await tick();
    expect(notified).toBe(0);
    expect(h.counts).toHaveLength(counts);
    expect(h.snap()).toBe(initialInboxSnapshot);
    expect(h.expired()).toBe(1);
  }
});

test('stop without a write does not expire, and start works again', async () => {
  const gate = deferred<number>();
  let held = true;
  const h = harness({ unread: () => held ? gate.promise : Promise.resolve(2) });
  h.controller.start();
  h.controller.stop();
  expect(h.expired()).toBe(0);
  held = false;
  h.controller.start(); await tick();
  gate.resolve(9); await tick();
  expect(h.snap()).toMatchObject({ ready: true, loading: false, listLoading: false });
  expect(h.snap().items).toHaveLength(1);
  expect(h.counts).toEqual([2]);
});

test('a failed load more keeps rows and cursor, and retry asks for the same page', async () => {
  let fail = false;
  const h = harness({ list: async cursor => { if (fail) throw new Error('down'); return cursor ? { items: [item(1), item(2)], nextCursor: null } : { items: [item(1)], nextCursor: 'c1' }; } });
  h.controller.start(); await tick();
  fail = true;
  await h.controller.more();
  expect(h.snap()).toMatchObject({ nextCursor: 'c1', listLoading: false });
  expect(h.snap().listError).toContain('Couldn’t load');
  expect(h.snap().items.map(row => row.id)).toEqual([uuid(1)]);
  await h.controller.act(item(1), 'accept');
  expect(h.calls.write).toHaveLength(0);
  fail = false;
  await h.controller.retryList();
  expect(h.calls.list).toEqual([null, 'c1', 'c1']);
  expect(h.snap().items.map(row => row.id)).toEqual([uuid(1), uuid(2)]); // Merged without duplicates.
  expect(h.snap()).toMatchObject({ listError: null, nextCursor: null });
});

test('revalidate reloads the list only when the count changed and keeps the screen on failure', async () => {
  let fail = false;
  const h = harness({ unread: async () => { if (fail) throw new Error('down'); return h.state.unread; } });
  h.controller.start(); await tick();
  await h.controller.revalidate();
  expect(h.calls.list).toHaveLength(1);
  h.state.unread = 4;
  await h.controller.revalidate();
  expect(h.calls.list).toHaveLength(2);
  const before = h.snap();
  fail = true;
  await h.controller.revalidate();
  expect(h.snap()).toBe(before);
});

test('the unread store dedupes, throttles for 30 s and can be expired', async () => {
  let time = 0, reads = 0;
  const gate = deferred<number>();
  const store = createUnreadStore({ read: () => { reads++; return reads === 1 ? gate.promise : Promise.resolve(reads); }, now: () => time });
  store.refreshUnread(me); store.refreshUnread(me);
  expect(reads).toBe(1);
  gate.resolve(5); await tick();
  expect(store.getUnreadSnapshot()).toEqual({ userId: me, count: 5 });
  expect(store.getUnreadSnapshot()).toBe(store.getUnreadSnapshot());
  time = 29999; store.refreshUnread(me); expect(reads).toBe(1);
  time = 30000; store.refreshUnread(me); await tick(); expect(reads).toBe(2);
  store.expireUnread(me); store.refreshUnread(me); await tick(); expect(reads).toBe(3);
  expect(store.getServerUnreadSnapshot()).toBeNull();
});

test('a published count beats an older read in flight, and failures keep the last value', async () => {
  let fail = false;
  const gate = deferred<number>();
  let signal: AbortSignal | undefined;
  const store = createUnreadStore({ read: (_user, s) => { signal = s; return fail ? Promise.reject(new Error('down')) : gate.promise; } });
  store.refreshUnread(me);
  store.publishUnread(me, 2);
  expect(signal?.aborted).toBe(true);
  gate.resolve(7); await tick();
  expect(store.getUnreadSnapshot()).toEqual({ userId: me, count: 2 });
  fail = true; store.expireUnread(me); store.refreshUnread(me); await tick();
  expect(store.getUnreadSnapshot()).toEqual({ userId: me, count: 2 });
  store.publishUnread(me, -1); store.publishUnread(me, 1.5);
  expect(store.getUnreadSnapshot()).toEqual({ userId: me, count: 2 });
});

test('a count is never stamped with, or kept for, another account', async () => {
  const gates = new Map([[me, deferred<number>()], [peer, deferred<number>()]]);
  const store = createUnreadStore({ read: user => gates.get(user)!.promise });
  let changes = 0;
  store.subscribeUnread(() => changes++);
  store.refreshUnread(me);
  store.refreshUnread(peer); // The account switched while the first read was running.
  gates.get(me)!.resolve(3); await tick();
  expect(store.getUnreadSnapshot()).toBeNull();
  gates.get(peer)!.resolve(8); await tick();
  expect(store.getUnreadSnapshot()).toEqual({ userId: peer, count: 8 });
  store.clearUnread();
  expect(store.getUnreadSnapshot()).toBeNull();
  expect(changes).toBe(2);

  const late = deferred<number>();
  const signedOut = createUnreadStore({ read: () => late.promise });
  signedOut.refreshUnread(me); signedOut.clearUnread();
  late.resolve(4); await tick();
  expect(signedOut.getUnreadSnapshot()).toBeNull();
});

test.describe('port', () => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const access = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: me, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.test-signature`;
  const session = `sb-127-auth-token=base64-${encode({ access_token: access, refresh_token: 'test-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer', user: { id: me } })}`;
  const sent: { url: string; authorization: string | null }[] = [];
  let reply: { status: number; body: unknown } = { status: 200, body: null };
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const env = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY };

  // Just enough of a browser for the real Supabase client to read its session cookie. Nothing leaves the process.
  test.beforeAll(() => {
    for (const name of ['window', 'document', 'fetch']) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    const document = { get cookie() { return session; }, set cookie(_value: string) {}, visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} };
    const window = { document, location: new URL('http://localhost:3200/'), addEventListener() {}, removeEventListener() {} };
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(input instanceof Request ? input.url : input), authorization: new Headers(init?.headers).get('authorization') });
      return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } });
    };
    for (const [name, value] of Object.entries({ window, document, fetch })) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54329';
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'test-public-key';
  });
  test.afterAll(() => {
    for (const [name, descriptor] of saved) if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete (globalThis as Record<string, unknown>)[name];
    if (env.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = env.url;
    if (env.key === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY; else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.key;
  });
  test.beforeEach(() => { sent.length = 0; });

  const signal = () => new AbortController().signal;
  const summary = (targetId: string, patch: object = {}) => ({ targetId, friendStatus: 'none', requestId: null, requestRevision: null, following: false, followRevision: 0, friendsCount: 0, followingCount: 0, unreadCount: 3, ...patch });

  test('a good page and summary are accepted with the pinned token', async () => {
    reply = { status: 200, body: { items: [item(1), item(2, { person: { id: peer, username: null, displayName: '  ' } })], nextCursor: 'c1' } };
    const page = await createInboxPort(me).list(null, signal());
    expect(page.items.map(row => row.person?.displayName)).toEqual(['Test Traveler', 'Traveler']);
    expect(page.nextCursor).toBe('c1');
    reply = { status: 200, body: { unreadCount: 3 } };
    expect(await createInboxPort(me).unread(signal())).toBe(3);
    expect(sent.map(call => call.authorization)).toEqual([`Bearer ${access}`, `Bearer ${access}`]);
  });

  test('a long name is shortened and never hides the inbox', async () => {
    const emoji = String.fromCodePoint(0x1f30d);
    const named = (n: number, displayName: string) => item(n, { person: { id: peer, username: null, displayName } });
    reply = { status: 200, body: { items: [named(1, emoji.repeat(80)), named(2, 'x'.repeat(500)), item(3)], nextCursor: null } };
    const page = await createInboxPort(me).list(null, signal());
    expect(page.items.map(row => row.person?.displayName)).toEqual([emoji.repeat(80), 'x'.repeat(100), 'Test Traveler']);
  });

  test('malformed rows, duplicate ids and an oversized cursor reject the whole page', async () => {
    const bad: Record<string, unknown> = {
      'bad id': { items: [{ ...item(1), id: 'x' }], nextCursor: null },
      'bad status': { items: [{ ...item(1), status: 'blocked' }], nextCursor: null },
      'no kind': { items: [{ ...item(1), kind: null }], nextCursor: null },
      'announcement without a title': { items: [{ ...news(1), title: '' }], nextCursor: null },
      'announcement with a long body': { items: [news(1, { body: 'x'.repeat(501) })], nextCursor: null },
      'announcement with a person': { items: [{ ...news(1), person: item(1).person }], nextCursor: null },
      'zero revision': { items: [{ ...item(1), revision: 0 }], nextCursor: null },
      'bad date': { items: [{ ...item(1), createdAt: 'soon' }], nextCursor: null },
      'bad username': { items: [{ ...item(1), person: { id: peer, username: '../x', displayName: 'A' } }], nextCursor: null },
      'missing person': { items: [{ ...item(1), person: null }], nextCursor: null },
      'one bad row of two': { items: [item(1), null], nextCursor: null },
      'duplicate ids': { items: [item(1), item(1)], nextCursor: null },
      'too many rows': { items: Array.from({ length: 51 }, (_, n) => item(n)), nextCursor: null },
      'oversized cursor': { items: [item(1)], nextCursor: 'c'.repeat(513) },
      'no items': { nextCursor: null },
    };
    for (const [name, body] of Object.entries(bad)) {
      reply = { status: 200, body };
      await expect(createInboxPort(me).list(null, signal()), name).rejects.toThrow('Couldn’t load notifications');
    }
    sent.length = 0;
    await expect(createInboxPort(me).list('c'.repeat(513), signal())).rejects.toThrow('Couldn’t load');
    expect(sent).toHaveLength(0);
    for (const body of [null, {}, { unreadCount: -1 }, { unreadCount: '3' }]) {
      reply = { status: 200, body };
      await expect(createInboxPort(me).unread(signal())).rejects.toThrow('Couldn’t load');
    }
  });

  test('app notifications are read next to buddy ones, and an unknown kind never hides the list', async () => {
    const unknown = { ...news(3), kind: 'reminder' };
    reply = { status: 200, body: { items: [news(1, { kind: 'welcome', link: '/discover' }), item(2), unknown, { ...item(4), kind: 'other' }], nextCursor: null } };
    const page = await createInboxPort(me).list(null, signal());
    expect(page.items).toEqual([news(1, { kind: 'welcome', link: '/discover' }), item(2), news(3)]);
    expect(sent[0].url).toContain('/rpc/list_notifications');
  });

  test('a session for a different user, a bad command or an aborted call sends no request', async () => {
    const other = createInboxPort(peer);
    await expect(other.unread(signal())).rejects.toThrow('Sign in');
    await expect(other.list(null, signal())).rejects.toThrow('Sign in');
    await expect(other.write({ action: 'read', notificationIds: [uuid(1)] }, signal())).rejects.toThrow('Sign in');
    await expect(createInboxPort('nobody').unread(signal())).rejects.toThrow('Sign in');
    await expect(createInboxPort(me).write({ action: 'read', notificationIds: ['x'] }, signal())).rejects.toThrow('couldn’t be confirmed');
    await expect(createInboxPort(me).unread(AbortSignal.abort())).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });

  test('write results map unchanged, gone and conflicts', async () => {
    const port = createInboxPort(me);
    const accept: InboxCommand = { action: 'accept', peerId: peer, requestId: uuid(5), expectedRevision: 1 };
    const decline: InboxCommand = { ...accept, action: 'decline' };
    reply = { status: 200, body: summary(peer, { friendStatus: 'friends', requestId: uuid(5), requestRevision: 2 }) };
    expect(await port.write(accept, signal())).toBe('applied');
    expect(await port.write(decline, signal())).toBe('unchanged');
    reply = { status: 200, body: summary(peer) };
    expect(await port.write(decline, signal())).toBe('applied');
    expect(await port.write(accept, signal())).toBe('unchanged');
    reply = { status: 409, body: { code: '40001', message: 'Request changed. Refresh before trying again.' } };
    await expect(port.write(accept, signal())).rejects.toThrow('couldn’t be confirmed');
    const read: InboxCommand = { action: 'read', notificationIds: [uuid(1), uuid(2)] };
    reply = { status: 200, body: { unreadCount: 0, readIds: [uuid(2), uuid(1)] } };
    expect(await port.write(read, signal())).toBe('applied');
    reply = { status: 200, body: { unreadCount: 0, readIds: [uuid(1)] } };
    expect(await port.write(read, signal())).toBe('gone');
    reply = { status: 403, body: { code: '42501', message: 'Request unavailable' } };
    await expect(port.write(accept, signal())).rejects.toThrow('couldn’t be confirmed');
    reply = { status: 200, body: { nonsense: true } };
    await expect(port.write(accept, signal())).rejects.toThrow('couldn’t be confirmed');
  });
});

test('seen rows are marked quietly: no message, no reload, and a failure changes nothing on screen', async () => {
  let fail = false;
  const h = harness({ write: async () => { if (fail) throw new Error('down'); return 'applied'; } });
  h.state.page = { items: [item(1), news(2), news(3)], nextCursor: 'c1' };
  h.controller.start(); await tick();
  h.state.unread = 1;
  await h.controller.markSeen([uuid(1), uuid(2)]);
  expect(h.calls.write).toEqual([{ action: 'read', notificationIds: [uuid(1), uuid(2)] }]);
  expect(h.calls.list).toEqual([null]);
  expect(h.counts.at(-1)).toBe(1);
  expect(h.snap()).toMatchObject({ message: null, error: null, busy: null, nextCursor: 'c1' });
  expect(h.snap().items.map(row => row.readAt !== null)).toEqual([true, true, false]);
  const before = h.snap();
  fail = true;
  await h.controller.markSeen([uuid(3)]);
  expect(h.snap()).toBe(before);
  expect(h.expired()).toBe(1);
  h.controller.stop();
  await h.controller.markSeen([uuid(3)]);
  expect(h.calls.write).toHaveLength(2);
});

test('a row counts as seen after staying on screen, once, and only while the page is in front', async () => {
  const saved: string[][] = [], wait = () => new Promise(resolve => setTimeout(resolve, 60));
  const tracker = createSeenTracker(20), save = (ids: string[]) => { saved.push(ids); };
  const on = (...ids: string[]) => tracker.visible(ids.map(id => ({ id, onScreen: true }))), off = (...ids: string[]) => tracker.visible(ids.map(id => ({ id, onScreen: false })));
  tracker.update({ ready: true, unread: ['a', 'b', 'c', 'd'], save });
  on('a', 'b', 'read'); await wait();
  expect(saved).toEqual([]); // Not in front yet.
  tracker.setActive(true);
  on('c'); off('c'); await wait();
  expect(saved).toEqual([['a', 'b']]); // Together; "c" left too soon and "read" was not unread.
  off('a'); on('a'); await wait();
  expect(saved).toHaveLength(1);
  tracker.update({ ready: false, unread: ['a', 'd'], save });
  on('d'); await wait();
  expect(saved).toHaveLength(1); // Waits for the list.
  tracker.update({ ready: true, unread: ['a', 'd'], save });
  expect(saved.at(-1)).toEqual(['d']);
  tracker.setActive(false); tracker.setActive(true); await wait();
  expect(saved.at(-1)).toEqual(['a', 'd']); // Still unread after coming back: tried again.
  tracker.setActive(false);
});

test('only links to our own pages get a button', () => {
  expect(notificationLink('/discover')).toEqual({ label: 'Explore journeys', href: '/discover' });
  expect(notificationLink('/create')).toEqual({ label: 'Create a journey', href: '/create' });
  expect(notificationLink(`/journey/${uuid(1)}`)).toEqual({ label: 'View journey', href: `/journey/${uuid(1)}` });
  for (const link of [null, '', '/app-update', '/profile', '//evil.example', 'https://evil.example', 'javascript:alert(1)', `/journey/${uuid(1)}/edit`, `/journey/${uuid(1)}?x=1`, `/journey/${uuid(1)}\n`, '/journey/abc']) expect(notificationLink(link), String(link)).toBeNull();
});

test('times and day headings follow the calendar', () => {
  const now = new Date(2027, 0, 1, 0, 30), ago = (minutes: number) => new Date(now.getTime() - minutes * 60000).toISOString();
  expect([0, 5, 120, 2880].map(minutes => timeAgo(ago(minutes), now.getTime()))).toEqual(['Just now', '5 min ago', '2 h ago', '2 d ago']);
  expect([29, 31, 24 * 60, 24 * 60 + 31].map(minutes => dayGroup(ago(minutes), now))).toEqual(['Today', 'Yesterday', 'Yesterday', 'Earlier']);
});

test('the login return path for notifications is accepted', () => {
  expect(safeNext('/notifications')).toBe('/notifications');
});
