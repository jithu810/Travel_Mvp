import type { ReactNode } from 'react';
import Link from 'next/link';
import { CreatorAvatar } from '@/components/journey/creator-avatar';
import { TravelImage } from '@/components/ui/travel-image';
import { journeyFacts } from '@/lib/discovery/phone-home';
import type { Journey } from '@/lib/discovery/types';
import { travellerLevel } from '@/lib/profile/badge';
import type { PublicProfile } from '@/lib/profile/queries';
import { PhoneProfileBar } from './phone-profile-bar';
import styles from './phone-profile.module.css';

function Tile({ journey }: { journey: Journey }) {
  const days = journey.durationDays, stops = journey.stops.length;
  return <Link href={`/journey/${journey.id}`} prefetch={false} data-testid="phone-profile-tile" className={styles.tile}
    aria-label={`Open journey: ${journey.title}, ${journey.destinationName || 'Journey'}, ${journeyFacts({ days, stops })}`}>
    <TravelImage src={journey.coverImage} alt="" sizes="(max-width: 767px) 34vw, 1px" />
    <span className={styles.caption}>
      <strong>{journey.title}</strong>
      <span className={styles.facts}>
        {days > 0 && <span><svg width="10" height="10" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="2.2"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M8 3v4M16 3v4M3 10h18" /></svg>{days}</span>}
        <span><svg width="10" height="10" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="2.2"><path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="3" /></svg>{stops}</span>
      </span>
    </span>
  </Link>;
}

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
          ? <details className={styles.bio}><summary><span className={styles.short}>{bio}</span><span className={styles.toggle} /></summary><p>{bio}</p></details>
          : <p className={styles.bio}>{bio}</p>)}
      </section>
      {owner && <nav aria-label="Profile journeys" className={styles.tabs}>
        <Link href={`/profile/${profile.username}`} replace scroll={false} aria-current={!drafts ? 'page' : undefined}>Published</Link>
        <Link href={`/profile/${profile.username}?tab=drafts`} replace scroll={false} aria-current={drafts ? 'page' : undefined}>Drafts</Link>
      </nav>}
    </div>
    {!journeys.length ? <div className={styles.message}>{empty}</div>
      : drafts ? <ul aria-label="Your drafts" className={styles.drafts}>{journeys.map(journey => <Draft key={journey.id} journey={journey} />)}</ul>
        : <div className={owner ? styles.tiles : `${styles.tiles} ${styles.spaced}`}>{journeys.map(journey => <Tile key={journey.id} journey={journey} />)}</div>}
  </div>;
}
