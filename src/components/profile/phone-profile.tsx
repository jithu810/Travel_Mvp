import type { ReactNode } from 'react';
import Link from 'next/link';
import { CreatorAvatar } from '@/components/journey/creator-avatar';
import type { Journey } from '@/lib/discovery/types';
import { travellerLevel } from '@/lib/profile/badge';
import type { ProfileStats, PublicProfile } from '@/lib/profile/queries';
import { PhoneProfileBar } from './phone-profile-bar';
import { PhoneTile } from './phone-tile';
import styles from './phone-profile.module.css';

function TabIcon({ path }: { path: string }) {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>;
}

function Draft({ journey }: { journey: Journey }) {
  return <li><Link href={`/create?draft=${journey.id}`} prefetch={false} aria-label={`Continue: ${journey.title}`} className={styles.draft}>
    <span className={styles.draftIcon} aria-hidden="true">↗</span>
    <span className={styles.draftCopy}><strong>{journey.title}</strong><span>Continue editing →</span></span>
    <span className={styles.private}>Private draft</span>
  </Link></li>;
}

export function PhoneProfile({ profile, stats, journeys, owner, drafts, notice, empty }: {
  profile: PublicProfile; stats: ProfileStats; journeys: Journey[]; owner: boolean; drafts: boolean; notice: ReactNode; empty: ReactNode;
}) {
  const name = profile.display_name || profile.username, bio = profile.bio?.trim();
  return <div data-phone-screen className={styles.screen}>
    <PhoneProfileBar owner={owner} />
    <div className={styles.inset}>
      {notice && <div className={styles.notice}>{notice}</div>}
      <section aria-label="Traveler profile" className={styles.identity}>
        <svg viewBox="0 0 200 200" fill="none" aria-hidden="true" stroke="#91beff" className={styles.atlas}><circle cx="100" cy="100" r="95" /><ellipse cx="100" cy="100" rx="45" ry="95" /><ellipse cx="100" cy="100" rx="95" ry="35" /><ellipse cx="100" cy="100" rx="120" ry="26" transform="rotate(-28 100 100)" /><g fill="#91beff" stroke="none"><circle cx="8" cy="124" r="3.5" /><circle cx="190" cy="58" r="2.5" /></g></svg>
        <div className={styles.row}>
          <CreatorAvatar name={name} src={profile.avatar_path} size="phone" />
          <div className={styles.who}>
            <div role="heading" aria-level={1} className={styles.name}>{name}</div>
            <p className={styles.handle}>@{profile.username}</p>
            {/* The level counts published stops, which are only loaded on the published tab. */}
            {!drafts && <span className={styles.badge}><svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="#91beff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="7" /><path d="M8.2 13.9 7 23l5-3 5 3-1.2-9.1" /></svg><span className="sr-only">Traveller level: </span>{travellerLevel(journeys)}</span>}
          </div>
        </div>
        <dl className={styles.stats}>
          {([['Journeys', profile.published_count], ['Buddies', stats.friends], ['Followers', stats.followers]] as const).map(([label, value]) =>
            <div key={label}><dt>{label}</dt><dd>{value ?? <><span aria-hidden="true">—</span><span className="sr-only">not available</span></>}</dd></div>)}
        </dl>
        {bio && (bio.length > 90
          ? <details className={styles.bio}><summary><span className={styles.short}>{bio}</span><span className={styles.toggle} /></summary></details>
          : <p className={styles.bio}>{bio}</p>)}
      </section>
      {owner && <nav aria-label="Profile journeys" className={styles.tabs}>
        <Link href={`/profile/${profile.username}`} replace scroll={false} aria-label="Published" aria-current={!drafts ? 'page' : undefined}><TabIcon path="M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z" /></Link>
        <Link href="/saved" aria-label="Saved journeys"><TabIcon path="M6 3h12v18l-6-4-6 4V3Z" /></Link>
        <Link href={`/profile/${profile.username}?tab=drafts`} replace scroll={false} aria-label="Drafts" aria-current={drafts ? 'page' : undefined}><TabIcon path="M11 4H4v16h16v-7M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5Z" /></Link>
      </nav>}
    </div>
    {!journeys.length ? <div className={styles.message}>{empty}</div>
      : drafts ? <ul aria-label="Your drafts" className={styles.drafts}>{journeys.map(journey => <Draft key={journey.id} journey={journey} />)}</ul>
        : <div className={owner ? styles.tiles : `${styles.tiles} ${styles.spaced}`}>{journeys.map(journey => <PhoneTile key={journey.id} journey={journey} />)}</div>}
  </div>;
}
