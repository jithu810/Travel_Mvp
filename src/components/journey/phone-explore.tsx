import type { ReactNode } from 'react';
import Link from 'next/link';
import { DestinationSearch } from '@/components/destination/destination-search';
import { TravelImage } from '@/components/ui/travel-image';
import type { DiscoverySort } from '@/lib/discovery/browse';
import type { ExploreJourney } from '@/lib/discovery/explore-types';
import { journeyFacts } from '@/lib/discovery/phone-home';
import type { TravelerFilter } from '@/lib/discovery/types';
import { searchResultHref } from '@/lib/journey/search-feed';
import { DiscoveryControls } from './discovery-controls';
import { SearchResults } from './search-results';
import styles from './phone-explore.module.css';

function Tile({ journey, first }: { journey: ExploreJourney; first: boolean }) {
  const days = journey.durationDays, stops = journey.stops.length;
  return <Link href={searchResultHref(journey.id)} prefetch={false} data-testid="phone-journey-tile" data-traveler={journey.travelerType} className={styles.tile}
    aria-label={`Open journey: ${journey.title}, ${journey.destinationName}, by ${journey.creatorName}, ${journeyFacts({ days, stops })}`}>
    <TravelImage src={journey.coverImage} alt="" sizes="(max-width: 767px) 50vw, (max-width: 1023px) and (orientation: portrait) 34vw, 1px" priority={first} />
    <span className={styles.caption}>
      <strong>{journey.title}</strong>
      {/* A place search can match a stop instead of the destination: say which one. */}
      <span className={styles.place}>{journey.matchingStops.length ? `Includes ${journey.matchingStops[0]}` : journey.destinationName}</span>
      <span className={styles.facts}>
        {days > 0 && <span><svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="2.2"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M8 3v4M16 3v4M3 10h18" /></svg>{days}</span>}
        <span><svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="2.2"><path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="3" /></svg>{stops}</span>
      </span>
    </span>
  </Link>;
}

export function PhoneExplore({ journeys, total, destination, search, sort, traveler, path, filters, clearSearch, clearDestination, notice, empty, pages }: {
  journeys: ExploreJourney[]; total: number; destination: string | null; search: string; sort: DiscoverySort; traveler: TravelerFilter;
  path: string; filters: Record<string, string>; clearSearch: string; clearDestination: string; notice: ReactNode; empty: ReactNode; pages: ReactNode;
}) {
  const filtered = sort !== 'all' || traveler !== 'all';
  const where = destination ? ` in ${destination}` : '';
  const status = notice ? '' : search ? `${total} ${total === 1 ? 'journey' : 'journeys'} found${where}` : destination ? `Journeys${where}` : sort === 'popular' ? 'Most liked journeys' : 'Newest journeys';
  return <div data-phone-screen className={styles.screen}>
    <p role="heading" aria-level={1} className="sr-only">Explore journeys</p>
    <div className={styles.bar}>
      <DestinationSearch key={path} compact filters={filters} journeySearch={{ path, value: search }} />
      <Link href="/saved" aria-label="Saved journeys" className={styles.saved}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><path d="M6 3h12v18l-6-4.5L6 21Z" /></svg>Saved</Link>
    </div>
    <div className={styles.context}>
      <div className={styles.line}>
        <span role="status">{status}</span>
        {search && <Link href={clearSearch}>Clear search</Link>}
        {destination && <Link href={clearDestination}>Clear destination</Link>}
      </div>
      <details className={styles.filters}>
        <summary>Filters{filtered && <><span className={styles.dot} aria-hidden="true" /><span className="sr-only">, in use</span></>}</summary>
        <div className={styles.options}><DiscoveryControls path={path} sort={sort} traveler={traveler} /></div>
      </details>
    </div>
    {notice && <div className={styles.message}>{notice}</div>}
    {journeys.length ? <SearchResults ids={journeys.map(journey => journey.id)} className={styles.tiles}>{journeys.map((journey, index) => <Tile key={journey.id} journey={journey} first={index < 2} />)}</SearchResults> : <div className={styles.message}>{empty}</div>}
    {pages && <div className={styles.pages}>{pages}</div>}
  </div>;
}
