'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, useTransition, type MouseEvent, type PointerEvent } from 'react';
import { DestinationSearch } from '@/components/destination/destination-search';
import { TravelImage } from '@/components/ui/travel-image';
import { playStoreUrl } from '@/lib/app-store';
import { arcCopies, arcMiddle, journeyFacts, nearestSheet, sheetHeights, type PhoneJourney, type SheetSize } from '@/lib/discovery/phone-home';
import styles from './phone-home.module.css';

const PhoneGlobe = dynamic(() => import('./phone-globe').then(module => module.PhoneGlobe), { ssr: false });
const phone = '(max-width: 767px)';
function watchPhone(change: () => void) { const query = window.matchMedia(phone); query.addEventListener('change', change); return () => query.removeEventListener('change', change); }

function Facts({ journey, likes = false }: { journey: PhoneJourney; likes?: boolean }) {
  return <span className={styles.facts}>
    {journey.days > 0 && <span><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M8 3v4M16 3v4M3 10h18" /></svg>{journey.days}</span>}
    <span><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="3" /></svg>{journey.stops}</span>
    {likes && <span>♡ {journey.likes}</span>}
  </span>;
}

const label = (journey: PhoneJourney) => `Open journey: ${journey.title}, ${journey.destination}, by ${journey.creator}, ${journeyFacts(journey)}`;

/** The app's tilted, looping card wheel. Settling on a card shows that journey on the globe. */
function Wheel({ journeys, selectedId, onLocate }: { journeys: PhoneJourney[]; selectedId: string | null; onLocate: (id: string) => void }) {
  const list = useRef<HTMLUListElement>(null);
  const touched = useRef(false), holding = useRef(false), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const count = journeys.length, middle = arcMiddle(count);
  const [start] = useState(() => middle + Math.max(0, journeys.findIndex(journey => journey.id === selectedId)));
  const step = () => (list.current?.firstElementChild as HTMLElement | null)?.offsetWidth || 1;

  const draw = useCallback(() => {
    const element = list.current;
    if (!element) return;
    const width = step(), flat = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    Array.from(element.children).forEach((cell, index) => {
      const distance = Math.max(-1, Math.min(1, index - element.scrollLeft / width)), away = Math.abs(distance);
      const card = cell.firstElementChild as HTMLElement;
      card.style.transform = flat ? `scale(${1 - 0.18 * away})` : `translateY(${18 * away}px) rotate(${7 * distance}deg) scale(${1 - 0.18 * away})`;
      card.style.opacity = String(1 - 0.4 * away);
    });
  }, []);

  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    let width = 0;
    // Runs on mount, when the wheel becomes visible and on rotation: keep the same card centred.
    const observer = new ResizeObserver(() => {
      const next = step();
      if (next !== width) { const index = width ? Math.round(element.scrollLeft / width) : start; width = next; element.scrollLeft = index * next; }
      draw();
    });
    observer.observe(element);
    return () => { observer.disconnect(); clearTimeout(timer.current); };
  }, [draw, start]);

  function settle() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const element = list.current;
      if (!element || holding.current) return;
      const index = Math.round(element.scrollLeft / step()), real = index % count;
      if (count > 1 && (index < middle || index >= middle + count)) element.scrollLeft = (middle + real) * step();
      if (touched.current && journeys[real].id !== selectedId) onLocate(journeys[real].id);
    }, 140);
  }
  function press(event: MouseEvent, index: number) {
    const element = list.current;
    // A tap on a side card brings it to the middle first, as in the app. Keyboard activation always opens.
    if (!element || event.detail === 0 || Math.round(element.scrollLeft / step()) === index) return;
    event.preventDefault(); touched.current = true;
    element.scrollTo({ left: index * step(), behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  const touch = () => { touched.current = true; };
  return <ul ref={list} aria-label="Recently shared journeys" className={styles.wheel} onScroll={() => { draw(); settle(); }} onWheel={touch} onKeyDown={touch} onPointerDown={touch}
    onTouchStart={() => { touch(); holding.current = true; }} onTouchEnd={() => { holding.current = false; settle(); }} onTouchCancel={() => { holding.current = false; settle(); }}>
    {Array.from({ length: arcCopies(count) }, (_, copy) => journeys.map((journey, real) => {
      const index = copy * count + real, main = index >= middle && index < middle + count;
      return <li key={`${copy}:${journey.id}`} aria-hidden={!main || undefined} className={styles.cell}>
        <Link href={`/journey/${journey.id}`} prefetch={false} draggable={false} tabIndex={main ? undefined : -1} aria-label={label(journey)} onClick={event => press(event, index)} className={`${styles.card} ${selectedId === journey.id ? styles.selected : ''}`}>
          <TravelImage src={journey.cover} alt="" sizes="300px" />
          <span className={styles.scrim} />
          <span className={styles.copy}><span>{journey.destination}</span><strong>{journey.title}</strong><span>By {journey.creator}</span><Facts journey={journey} likes /></span>
        </Link>
      </li>;
    }))}
  </ul>;
}

export function PhoneHome({ journeys, signedIn, error }: { journeys: PhoneJourney[]; signedIn: boolean; error: boolean }) {
  const router = useRouter();
  const screen = useRef<HTMLDivElement>(null), sheet = useRef<HTMLDivElement>(null);
  const isPhone = useSyncExternalStore(watchPhone, () => window.matchMedia(phone).matches, () => false);
  const [layout, setLayout] = useState({ height: 0, menu: 86 });
  const [size, setSize] = useState<SheetSize>('collapsed');
  const [drag, setDrag] = useState<number | null>(null);
  const grip = useRef<{ y: number; height: number; moved: boolean } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [worldVersion, setWorldVersion] = useState(0);
  const [visible, setVisible] = useState(24);
  const [refreshing, refresh] = useTransition();

  useEffect(() => {
    const element = screen.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      const menu = document.querySelector('nav[aria-label="Mobile navigation"]')?.getBoundingClientRect();
      const height = element.clientHeight;
      if (height) setLayout({ height, menu: menu?.height ? Math.max(0, height - menu.top) + 12 : 86 });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Browser bars leave less room than the app has. On short screens the menu's own Create button replaces the bar.
  const createBar = layout.height >= 740;
  const clearance = layout.menu + (createBar ? 68 : 0);
  const heights = sheetHeights(layout.height, clearance, 64);
  const settled = layout.height ? heights[size] : 352;
  const selected = journeys.find(journey => journey.id === selectedId) || null;
  const expanded = size === 'expanded';
  const open = useCallback((id: string) => router.push(`/journey/${id}`), [router]);
  const notice = !selected ? 'Journeys from our global community' : selected.places.length ? `Tap a stop to open ${selected.title}` : 'No mapped stops for this journey. Open its story to explore.';

  function down(event: PointerEvent<HTMLButtonElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    grip.current = { y: event.clientY, height: sheet.current?.offsetHeight || settled, moved: false };
  }
  function move(event: PointerEvent) {
    const from = grip.current;
    if (!from || (!from.moved && Math.abs(event.clientY - from.y) < 6)) return;
    from.moved = true;
    setDrag(Math.max(heights.peek, Math.min(heights.expanded, from.height + from.y - event.clientY)));
  }
  function up() {
    if (drag !== null) setSize(nearestSheet(heights, drag));
    setDrag(null);
  }

  return <div ref={screen} className={`${styles.screen} md:hidden`}>
    <h1 className="sr-only">Explore journeys</h1>
    {isPhone && <PhoneGlobe journey={selected} bottom={expanded ? heights.collapsed : settled} worldVersion={worldVersion} onOpen={open} />}
    <div className={styles.shade} />
    <div className={styles.top}>
      <DestinationSearch compact />
      <Link href={signedIn ? '/profile' : '/login'} aria-label={signedIn ? 'Your profile' : 'Login / Profile'} className={styles.account}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M5 21v-2a7 7 0 0 1 14 0v2" /><circle cx="12" cy="7" r="4" /></svg></Link>
    </div>
    {/* Opens the landing page until NEXT_PUBLIC_PLAY_STORE_URL is set, then the Play Store. */}
    {!expanded && <Link href={playStoreUrl() || '/'} className={styles.app}><span>Get the app</span></Link>}
    {!expanded && <button type="button" aria-label="Reset globe to world view" onClick={() => { setSelectedId(null); setWorldVersion(version => version + 1); }} style={{ bottom: (drag ?? settled) + 10 }} className={styles.world}><span><svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18" /></svg></span></button>}

    <div ref={sheet} style={{ height: drag ?? settled }} className={`${styles.sheet} ${drag !== null ? styles.dragging : ''}`}>
      <button type="button" aria-expanded={expanded} aria-label={expanded ? 'Collapse journeys' : 'Expand journeys'} className={styles.handle}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        onClick={() => { const moved = grip.current?.moved; grip.current = null; if (!moved) setSize(size === 'collapsed' ? 'expanded' : 'collapsed'); }}>{expanded ? '⌄ Collapse' : '⌃ Explore journeys'}</button>
      <div inert={size === 'peek' && drag === null} className={`flex min-h-0 flex-1 flex-col transition-opacity ${size === 'peek' && drag === null ? 'opacity-0' : ''}`}>
        <div className={styles.heading}><h2>Recently shared</h2><div className="flex">
          <button type="button" aria-label="Clear located journey" disabled={!selected} onClick={() => setSelectedId(null)} className={styles.clear}>×</button>
          <button type="button" disabled={refreshing} onClick={() => refresh(() => router.refresh())}>{refreshing ? 'Refreshing…' : '↻ Refresh'}</button>
        </div></div>
        <p aria-live="polite" className={styles.notice}>{expanded ? 'Tap a journey to open its story.' : notice}</p>
        {!journeys.length ? <p className={styles.empty}>{error ? 'A small detour. Tap Refresh to try again.' : 'The next story is still to come. No public journeys yet.'}</p>
          : expanded ? <div className={styles.grid} style={{ paddingBottom: clearance }}>
            <div className={styles.tiles}>{journeys.slice(0, visible).map(journey => <Link key={journey.id} href={`/journey/${journey.id}`} prefetch={false} aria-label={label(journey)} className={styles.tile}>
              <TravelImage src={journey.cover} alt="" sizes="34vw" />
              <span className={styles.caption}><strong>{journey.title}</strong><span>{journey.destination}</span><Facts journey={journey} /></span>
            </Link>)}</div>
            {visible < journeys.length ? <button type="button" onClick={() => setVisible(value => value + 24)} className={styles.more}>More journeys</button> : <p className={styles.end}>You’re up to date with recent journeys.</p>}
          </div>
          : <Wheel key={journeys.slice(0, 24).map(journey => journey.id).join()} journeys={journeys.slice(0, 24)} selectedId={selectedId} onLocate={setSelectedId} />}
      </div>
    </div>
    {createBar && <Link href="/create" style={{ bottom: layout.menu }} className={styles.create}>Start your own journey<span>Create Journey ↗</span></Link>}
  </div>;
}
