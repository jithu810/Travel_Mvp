import Link from 'next/link';
import { TravelImage } from '@/components/ui/travel-image';
import { journeyFacts } from '@/lib/discovery/phone-home';
import type { Journey } from '@/lib/discovery/types';
import styles from './phone-profile.module.css';

/** The app's three-column journey tile, shared by the phone Profile and Saved pages. */
export function PhoneTile({ journey }: { journey: Journey }) {
  const days = journey.durationDays, stops = journey.stops.length;
  return <Link href={`/journey/${journey.id}`} prefetch={false} data-testid="phone-profile-tile" className={styles.tile}
    aria-label={`Open journey: ${journey.title}, ${journey.destinationName || 'Journey'}, ${journeyFacts({ days, stops })}`}>
    <TravelImage src={journey.coverImage} alt="" sizes="(max-width: 767px) 34vw, (max-width: 1023px) and (orientation: portrait) 25vw, 1px" />
    <span className={styles.caption}>
      <strong>{journey.title}</strong>
      <span className={styles.facts}>
        {days > 0 && <span><svg width="10" height="10" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="2.2"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M8 3v4M16 3v4M3 10h18" /></svg>{days}</span>}
        <span><svg width="10" height="10" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="2.2"><path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="3" /></svg>{stops}</span>
      </span>
    </span>
  </Link>;
}
