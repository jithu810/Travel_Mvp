import type { ReactNode } from 'react';
import Link from 'next/link';
import { CreatorAvatar } from '@/components/journey/creator-avatar';
import type { Journey } from '@/lib/discovery/types';
import { travellerLevel } from '@/lib/profile/badge';
import type { PublicProfile } from '@/lib/profile/queries';
import { PhoneProfileBar } from './phone-profile-bar';
import { PhoneTile } from './phone-tile';
import styles from './phone-profile.module.css';

function Draft({ journey }: { journey: Journey }) {
  return <li><Link href={`/create?draft=${journey.id}`} prefetch={false} aria-label={`Continue: ${journey.title}`} className={styles.draft}>
    <span className={styles.draftIcon} aria-hidden="true">↗</span>
    <span className={styles.draftCopy}><strong>{journey.title}</strong><span>Continue editing →</span></span>
    <span className={styles.private}>Private draft</span>
  </Link></li>;
}

export function PhoneProfile({ profile, journeys, owner, drafts, notice, empty }: {
  profile: PublicProfile; journeys: Journey[]; owner: boolean; drafts: boolean; notice: ReactNode; empty: ReactNode;
}) {
  const name = profile.display_name || profile.username, bio = profile.bio?.trim();
  return <div data-phone-screen className={styles.screen}>
    <PhoneProfileBar owner={owner} />
    <div className={styles.inset}>
      {notice && <div className={styles.notice}>{notice}</div>}
      <section aria-label="Traveler profile" className={styles.identity}>
        <svg viewBox="0 0 200 200" fill="none" aria-hidden="true" stroke="#91beff" className={styles.atlas}><circle cx="100" cy="100" r="95" /><ellipse cx="100" cy="100" rx="45" ry="95" /><ellipse cx="100" cy="100" rx="95" ry="35" /><ellipse cx="100" cy="100" rx="120" ry="26" transform="rotate(-28 100 100)" /></svg>
        <div className={styles.row}>
          <CreatorAvatar name={name} src={profile.avatar_path} size="phone" />
          <div className={styles.who}>
            <div role="heading" aria-level={1} className={styles.name}>{name}</div>
            <p className={styles.handle}>@{profile.username}</p>
            {/* The level counts published stops, which are only loaded on the published tab. */}
            {!drafts && <span className={styles.badge}><span className="sr-only">Traveller level: </span>{travellerLevel(journeys)}</span>}
          </div>
        </div>
        <p className={styles.count}>{profile.published_count} public {profile.published_count === 1 ? 'journey' : 'journeys'}</p>
        {bio && (bio.length > 90
          ? <details className={styles.bio}><summary><span className={styles.short}>{bio}</span><span className={styles.toggle} /></summary></details>
          : <p className={styles.bio}>{bio}</p>)}
      </section>
      {owner && <nav aria-label="Profile journeys" className={styles.tabs}>
        <Link href={`/profile/${profile.username}`} replace scroll={false} aria-current={!drafts ? 'page' : undefined}>Published</Link>
        <Link href={`/profile/${profile.username}?tab=drafts`} replace scroll={false} aria-current={drafts ? 'page' : undefined}>Drafts</Link>
      </nav>}
    </div>
    {!journeys.length ? <div className={styles.message}>{empty}</div>
      : drafts ? <ul aria-label="Your drafts" className={styles.drafts}>{journeys.map(journey => <Draft key={journey.id} journey={journey} />)}</ul>
        : <div className={owner ? styles.tiles : `${styles.tiles} ${styles.spaced}`}>{journeys.map(journey => <PhoneTile key={journey.id} journey={journey} />)}</div>}
  </div>;
}
