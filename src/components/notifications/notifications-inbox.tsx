'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createInboxController, initialInboxSnapshot } from '@/lib/connections/inbox';
import { createInboxPort } from '@/lib/connections/queries';
import { BellMark } from './bell-mark';
import { AppMark, buddyMessage, PersonMark } from './notification-marks';
import { PhoneNotifications } from './phone-notifications';
import phone from './phone-notifications.module.css';
import { notificationLink } from '@/lib/connections/links';
import { timeAgo } from '@/lib/connections/time-ago';
import type { AppItem, BuddyItem, InboxItem } from '@/lib/connections/types';
import { expireUnread, publishUnread } from '@/lib/connections/unread';
import { createClient } from '@/lib/supabase/client';
import { useIsPhone } from '@/lib/use-phone';

const control = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-line px-6 text-sm font-semibold text-foreground hover:bg-inset disabled:opacity-60';
const quiet = 'inline-flex min-h-11 min-w-11 items-center text-sm font-medium text-accent underline-offset-4 hover:underline disabled:opacity-60';
const serverSnapshot = () => initialInboxSnapshot;

export function NotificationsInbox({ userId }: { userId: string }) {
  const router = useRouter();
  const isPhone = useIsPhone();
  const [controller] = useState(() => createInboxController(createInboxPort(userId), userId, {
    onUnread: count => publishUnread(userId, count),
    onExpire: () => expireUnread(userId),
  }));
  const { ready, loading, listLoading, busy, uncertain, error, listError, message, items, nextCursor } = useSyncExternalStore(controller.subscribe, controller.getSnapshot, serverSnapshot);
  const root = useRef<HTMLElement>(null);
  // The row to return to when the pressed button disappears or is disabled.
  const pressed = useRef<{ rowId: string | null; done: boolean } | null>(null);
  const [, setSettled] = useState(0);
  // The browser session no longer matches this page. The server may still return the same person, so offer a way back.
  const [sessionLost, setSessionLost] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    controller.start();
    const visible = () => { if (document.visibilityState === 'visible') void controller.revalidate(); };
    document.addEventListener('visibilitychange', visible);
    const { data: { subscription } } = createClient().auth.onAuthStateChange((_event, session) => {
      if ((session?.user.id ?? null) !== userId) { controller.stop(); setSessionLost(true); router.refresh(); }
      else { setSessionLost(false); controller.start(); }
    });
    return () => { document.removeEventListener('visibilitychange', visible); subscription.unsubscribe(); controller.stop(); };
  }, [controller, router, userId, attempt]);

  useEffect(() => {
    const target = pressed.current;
    if (!target?.done || busy || loading || listLoading) return;
    pressed.current = null;
    const focused = document.activeElement;
    // Leave focus alone if it is still on a usable control.
    if (focused && focused !== document.body && !focused.matches(':disabled')) return;
    const row = [...root.current?.querySelectorAll<HTMLElement>('[data-row]') ?? []].find(element => element.dataset.row === target.rowId);
    (row ?? root.current)?.focus();
  });

  function run(work: () => Promise<void>, rowId: string | null = null) {
    const target = { rowId, done: false };
    pressed.current = target;
    void work().finally(() => { target.done = true; setSettled(value => value + 1); });
  }

  /** Subscribes again, which reads the browser session and either starts the list or stops here again. */
  async function reconnect() { setSessionLost(false); setAttempt(value => value + 1); }

  const working = loading || listLoading || !!busy;
  const blocked = !ready || working || uncertain || !!listError;
  const failure = sessionLost ? 'Your sign-in changed. Try again to check your notifications.' : uncertain ? error || 'We could not confirm that change. Check your notifications again.' : error;
  const waiting = !failure && !listError && !items.length && (!ready || loading || listLoading);

  const meta = (item: InboxItem) => <div className="flex flex-none flex-col items-end gap-1 text-xs leading-6 text-muted">
    <time dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString()}>{timeAgo(item.createdAt)}</time>
    {item.readAt === null && <span className="flex items-center gap-1.5 font-semibold text-accent"><span aria-hidden="true" className="h-2 w-2 rounded-full bg-accent" />Unread</span>}
  </div>;
  const markAsRead = (item: InboxItem, label: string) => item.readAt === null && <button type="button" disabled={blocked} aria-label={label} onClick={() => run(() => controller.act(item, 'read'), item.id)} className={quiet}>Mark as read</button>;

  function appRow(item: AppItem) {
    const link = notificationLink(item.link);
    return <li key={item.id} data-row={item.id} tabIndex={-1} className="border-b border-line/60 px-4 pt-4 pb-2 last:border-b-0 sm:px-5">
      <div className="flex items-start gap-3">
        <AppMark welcome={item.kind === 'welcome'} className="h-12 w-12" />
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <p className="leading-6 font-semibold">{item.title}</p>
          <p className={`mt-1 text-sm leading-6 whitespace-pre-line ${item.readAt === null ? 'text-foreground' : 'text-muted'}`}>{item.body}</p>
        </div>
        {meta(item)}
      </div>
      <div className="flex flex-wrap gap-x-5 pl-15">
        {link && <Link href={link.href} className={quiet}>{link.label}</Link>}
        {markAsRead(item, `Mark as read, ${item.title}`)}
      </div>
    </li>;
  }

  function buddyRow(item: BuddyItem) {
    const { id, person, kind, status, readAt } = item;
    const name = person.displayName;
    const respond = kind === 'friend_request' && status === 'pending';
    const accepted = kind === 'friend_accepted';
    // Requests waiting for an answer are raised; everything else stays flat.
    return <li key={id} data-row={id} tabIndex={-1} className={respond ? 'my-3 rounded-3xl border border-line bg-surface p-4 sm:p-5' : 'border-b border-line/60 px-4 pt-4 pb-2 last:border-b-0 sm:px-5'}>
      <div className="flex items-start gap-3">
        <PersonMark person={person} accepted={accepted} className="h-12 w-12 text-lg" />
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <p className="leading-6 font-semibold"><bdi>{name}</bdi></p>
          {person.username && <p className="text-sm text-muted">@{person.username}</p>}
          <p className={`mt-1 text-sm leading-6 ${readAt === null ? 'text-foreground' : 'text-muted'}`}>{buddyMessage(item)}</p>
        </div>
        {meta(item)}
      </div>
      {respond && <div className="mt-4 grid grid-cols-2 gap-2 sm:flex sm:pl-15">
        <button type="button" disabled={blocked} aria-label={`Accept request from ${name}`} onClick={() => run(() => controller.act(item, 'accept'), id)} className="inline-flex min-h-11 items-center justify-center rounded-full bg-brand px-6 text-sm font-semibold text-white disabled:opacity-60">Accept</button>
        <button type="button" disabled={blocked} aria-label={`Decline request from ${name}`} onClick={() => run(() => controller.act(item, 'decline'), id)} className={control}>Decline</button>
      </div>}
      <div className={`flex flex-wrap gap-x-5 pl-15 ${respond ? 'mt-1 -mb-2' : ''}`}>
        {person.username && <Link href={`/profile/${encodeURIComponent(person.username)}`} aria-label={`View profile of ${name}`} className={quiet}>View profile</Link>}
        {markAsRead(item, `Mark as read, notification from ${name}`)}
      </div>
    </li>;
  }

  return <section ref={root} tabIndex={-1} aria-label="Your notifications" className={`mt-4 ${phone.inbox}`}>
    <p aria-live="polite" className={`text-sm text-muted ${phone.inset} ${phone.status}`}>{busy ? 'Checking the update…' : waiting ? 'Loading notifications…' : message}</p>
    {failure && <div className={`mt-3 ${phone.inset}`}>
      <p role="alert" className="text-sm text-danger">{failure}</p>
      <button type="button" disabled={working} onClick={() => run(sessionLost ? reconnect : () => controller.reload())} className={`${control} mt-2`}>Try again</button>
    </div>}
    {waiting && <div aria-hidden="true" className="motion-safe:animate-pulse">{[0, 1, 2].map(value => <div key={value} className="flex gap-3 px-4 py-5 sm:px-5"><div className="h-12 w-12 rounded-full bg-inset" /><div className="flex-1 space-y-3 pt-1"><div className="h-4 w-2/5 rounded-full bg-inset" /><div className="h-3 w-3/5 rounded-full bg-inset" /></div></div>)}</div>}
    {items.length > 0 && (isPhone
      ? <PhoneNotifications items={items} blocked={blocked} onAnswer={(item, action) => run(() => controller.act(item, action), item.id)} onSeen={ids => { void controller.markSeen(ids); }} />
      : <ul>{items.map(item => item.person === null ? appRow(item) : buddyRow(item))}</ul>)}
    {ready && !working && !failure && !listError && !items.length && !nextCursor && <div className={`mt-2 flex items-center gap-4 rounded-3xl border border-line bg-surface p-5 sm:p-6 ${phone.inset}`}><BellMark /><p className="leading-6 text-muted">No notifications yet. Buddy requests and news appear here.</p></div>}
    {listError && <div className={`mt-3 ${phone.inset}`}>
      <p role="alert" className="text-sm text-danger">{listError}</p>
      {!failure && <button type="button" disabled={working} onClick={() => run(() => ready ? controller.retryList() : controller.reload())} className={`${control} mt-2`}>Retry list</button>}
    </div>}
    {nextCursor && !listError && <div className={`mt-4 ${phone.inset}`}><button type="button" disabled={blocked} onClick={() => run(() => controller.more(), items.at(-1)?.id)} className={`${control} w-full`}>{listLoading ? 'Loading…' : 'Load more'}</button></div>}
  </section>;
}
