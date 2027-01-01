'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AppMark, buddyMessage, PersonMark } from './notification-marks';
import styles from './phone-notifications.module.css';
import { notificationLink } from '@/lib/connections/links';
import { createSeenTracker } from '@/lib/connections/seen';
import { dayGroup, timeAgo, type DayGroup } from '@/lib/connections/time-ago';
import type { InboxItem } from '@/lib/connections/types';

type Props = {
  items: readonly InboxItem[];
  /** Waiting for a load or an answer: buttons are off and nothing is marked as read. */
  blocked: boolean;
  onAnswer: (item: InboxItem, action: 'accept' | 'decline') => void;
  onSeen: (ids: string[]) => void;
};

/** The mobile app's compact rows under day headings. An unread row that stays on screen is marked as read by itself. */
export function PhoneNotifications({ items, blocked, onAnswer, onSeen }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [tracker] = useState(() => createSeenTracker());
  // Rows read during this visit keep the dot's space, so their text does not move. A screen reader still hears "New" there.
  const [readHere, setReadHere] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    tracker.update({ ready: !blocked, unread: items.filter(item => item.readAt === null).map(item => item.id),
      save: ids => { setReadHere(previous => new Set([...previous, ...ids])); onSeen(ids); } });
  });
  useEffect(() => {
    const follow = () => tracker.setActive(document.visibilityState === 'visible');
    follow();
    document.addEventListener('visibilitychange', follow);
    return () => { document.removeEventListener('visibilitychange', follow); tracker.setActive(false); };
  }, [tracker]);
  useEffect(() => {
    // On screen: 60% of the row, or a tall row that fills 60% of the screen. The bottom bar covers the last part.
    const observer = new IntersectionObserver(entries => tracker.visible(entries.map(entry => ({
      id: (entry.target as HTMLElement).dataset.row!,
      onScreen: entry.intersectionRatio >= 0.6 || (!!entry.rootBounds && entry.intersectionRect.height >= entry.rootBounds.height * 0.6),
    }))), { rootMargin: '0px 0px -74px 0px', threshold: [0, 0.2, 0.4, 0.6, 0.8, 1] });
    root.current?.querySelectorAll('[data-row]').forEach(row => observer.observe(row));
    return () => observer.disconnect();
  }, [items, tracker]);

  // The list arrives newest first, so each group is one run of rows.
  const groups: { day: DayGroup; items: InboxItem[] }[] = [];
  for (const item of items) {
    const day = dayGroup(item.createdAt), last = groups.at(-1);
    if (last?.day === day) last.items.push(item); else groups.push({ day, items: [item] });
  }

  function row(item: InboxItem) {
    const { id, person, readAt, createdAt } = item, unread = readAt === null;
    const request = person !== null && item.kind === 'friend_request' && item.status === 'pending';
    const link = person === null ? notificationLink(item.link) : person.username ? { label: 'View profile', href: `/profile/${encodeURIComponent(person.username)}` } : null;
    return <li key={id} data-row={id} tabIndex={-1} className={`${styles.row} ${unread || request ? styles.fresh : ''} ${link ? '' : styles.bare}`}>
      <div className={styles.heading}>
        {person === null ? <AppMark welcome={item.kind === 'welcome'} className="h-10 w-10" /> : <PersonMark person={person} accepted={item.kind === 'friend_accepted'} className="h-10 w-10 text-base" />}
        <div className={styles.copy}>
          <div className={styles.line}>
            <p className={styles.name} data-name>{person === null ? item.title : <bdi>{person.displayName}</bdi>}</p>
            <div className={styles.meta}>
              <time dateTime={createdAt} title={new Date(createdAt).toLocaleString()}>{timeAgo(createdAt)}</time>
              {unread ? <span className={styles.dot}><span className="sr-only">Unread</span></span> : readHere.has(id) && <span className={styles.dotSpace}><span className="sr-only">New</span></span>}
            </div>
          </div>
          {person?.username && <p className={styles.username}>@{person.username}</p>}
          <p className={styles.body}>{person === null ? item.body : buddyMessage(item)}</p>
        </div>
      </div>
      {request && <div className={styles.answers}>
        <button type="button" disabled={blocked} aria-label={`Accept request from ${person.displayName}`} onClick={() => onAnswer(item, 'accept')} className="bg-brand">Accept</button>
        <button type="button" disabled={blocked} aria-label={`Decline request from ${person.displayName}`} onClick={() => onAnswer(item, 'decline')}>Decline</button>
      </div>}
      {link && <Link href={link.href} aria-label={person === null ? undefined : `View profile of ${person.displayName}`} className={styles.link}>{link.label}</Link>}
    </li>;
  }

  return <div ref={root}>{groups.map(group => <section key={group.day} aria-label={group.day}>
    <h2 className={styles.day}>{group.day}</h2>
    <ul>{group.items.map(row)}</ul>
  </section>)}</div>;
}
