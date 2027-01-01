'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { CreatorAvatar } from './creator-avatar';
import { useJourneyActions, type JourneyActionProps } from './use-journey-actions';
import { PickStops, RemixChoices } from './pick-stops';
import { StopArt } from './stop-art';
import { travelHref } from '@/lib/journey/pick-stops';
import { orderedStops } from '@/lib/journey/map-data';
import { arrivalOf, clearArrival, placeInResults, searchResultHref, setArrival, takeHint, type Step } from '@/lib/journey/search-feed';
import type { JourneyStop } from '@/lib/journey/types';
import { useIsPhone } from '@/lib/use-phone';
import styles from './phone-journey.module.css';

const PhoneJourneyMap = dynamic(() => import('./phone-journey-map').then(module => module.PhoneJourneyMap), { ssr: false });
const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A journey passed by in a quick run of swipes never creates its map: every map is a billed load. */
const MAP_WAIT = 1000;

type IconName = 'back' | 'fit' | 'heart' | 'bookmark' | 'share';
function Icon({ name, filled = false }: { name: IconName; filled?: boolean }) {
  const path = {
    back: 'm15 5-7 7 7 7',
    fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
    heart: 'M12 20S4 15 4 9a4 4 0 0 1 8-1 4 4 0 0 1 8 1c0 6-8 11-8 11Z',
    bookmark: 'M6 4h12v17l-6-4-6 4V4Z',
    share: 'M12 15V4m-4 4 4-4 4 4M5 13v7h14v-7',
  }[name];
  return <svg width="24" height="24" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} aria-hidden="true" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>;
}

function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const trigger = document.activeElement, modal = dialog.current;
    modal?.showModal();
    return () => { modal?.close(); if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true }); };
  }, []);
  // React also passes on the cancel of a dialog opened inside this one, such as the login box.
  return <dialog ref={dialog} aria-label={title} onCancel={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); onClose(); }} className={styles.panel}>
    <div className={styles.panelHead}><h2>{title}</h2><button type="button" onClick={onClose}>Close</button></div>
    <div className={styles.panelBody}>{children}</div>
  </dialog>;
}

type Actions = ReturnType<typeof useJourneyActions>;
function Rail({ actions, isPublic }: { actions: Actions; isPublic: boolean }) {
  const { liked, saved, likes, disabled, act, share } = actions;
  return <div role="group" aria-label="Social actions" className={styles.rail}>
    <button type="button" disabled={disabled} aria-pressed={liked} aria-label={`${liked ? 'Unlike' : 'Like'} journey, ${likes} ${likes === 1 ? 'like' : 'likes'}`} onClick={() => act('like')}><Icon name="heart" filled={liked} /><span>{likes}</span></button>
    <button type="button" disabled={disabled} aria-pressed={saved} aria-label={saved ? 'Remove journey from Saved' : 'Save journey'} onClick={() => act('save')}><Icon name="bookmark" filled={saved} /></button>
    <button type="button" disabled={!isPublic} aria-label="Share public journey" onClick={share}><Icon name="share" /></button>
  </div>;
}

/** Only mounted on phones, so computers never load a second set of account actions. */
function Live({ action, children }: { action: JourneyActionProps; children: (actions: Actions) => ReactNode }) {
  const actions = useJourneyActions(action);
  const { message, failed, clearMessage } = actions;
  const clear = useRef(clearMessage);
  useEffect(() => { clear.current = clearMessage; });
  useEffect(() => {
    if (!message || failed) return;
    const timer = setTimeout(() => clear.current(), 4000);
    return () => clearTimeout(timer);
  }, [message, failed]);
  const note = actions.stateError || message;
  return <>{children(actions)}{note && <p role={failed || actions.stateError ? 'alert' : 'status'} className={styles.toast}>{note}</p>}{actions.dialog}</>;
}

export type PhoneJourneyProps = {
  action: JourneyActionProps; stops: JourneyStop[];
  creator: { name: string; username: string | null; avatar: string | null };
  source: { id: string; title: string } | null; about: ReactNode;
};

/** The app's journey screen: map on top, one swipeable card per stop below it. */
export function PhoneJourney({ action, stops, creator, source, about }: PhoneJourneyProps) {
  const router = useRouter();
  const isPhone = useIsPhone();
  const all = useMemo(() => orderedStops(stops), [stops]);
  // The stops picked for this trip. The same map and cards then show only those, as in the app.
  const [trip, setTrip] = useState<string[] | null>(null);
  const sorted = useMemo(() => trip ? all.filter(item => trip.includes(item.id)) : all, [all, trip]);
  const [position, setIndex] = useState(0);
  const [fitVersion, setFitVersion] = useState(0);
  const [panel, setPanel] = useState<'about' | 'story' | 'remix' | 'pick' | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const leaving = useRef<Animation | null>(null);
  const press = useRef<{ x: number; y: number; dx: number; dy: number; swiping: 'stops' | 'journeys' | null } | null>(null), swiped = useRef(false);
  const start = useRef<HTMLAnchorElement>(null), toStart = useRef(false);
  // The button that opened the picker is gone, or has become Remove.
  useEffect(() => { if (toStart.current) start.current?.focus({ preventScroll: true }); toStart.current = false; }, [trip]);
  const count = sorted.length, index = Math.min(position, Math.max(0, count - 1)), stop = sorted[index];

  // Opened from Search: swiping up or down goes through the results, as in the app.
  const fromSearch = useSearchParams().get('from') === 'search';
  const place = useMemo(() => isPhone && fromSearch ? placeInResults(action.id) : null, [isPhone, fromSearch, action.id]);
  const paging = !!place && !trip && !panel;
  const body = useRef<HTMLDivElement>(null), turning = useRef(false);
  const [opening, openJourney] = useTransition();
  const stopWait = useRef<() => void>(undefined);
  const [arrived] = useState(() => arrivalOf(action.id));
  const [showMap, setShowMap] = useState(!arrived);
  const [fits, setFits] = useState(false);
  const [notice, setNotice] = useState('');
  useLayoutEffect(() => {
    if (arrived && !still()) body.current?.animate([{ transform: `translateY(${arrived * 24}%)`, opacity: 0.3 }, { transform: 'none', opacity: 1 }], { duration: 180, easing: 'ease-out' });
  }, [arrived]);
  // A finger on the card may be the next swipe, so the wait pauses until it lifts. Leaving stops it, as this page
  // stays until the next one is ready. It starts again if that one did not open.
  useEffect(() => {
    const element = card.current;
    if (!arrived || showMap || opening || !element) return;
    let timer: ReturnType<typeof setTimeout>, held = false;
    const wait = () => { timer = setTimeout(() => { clearArrival(action.id); setShowMap(true); }, MAP_WAIT); };
    const hold = () => { held = true; clearTimeout(timer); };
    const release = () => { if (held && !turning.current) wait(); held = false; };
    wait();
    stopWait.current = () => clearTimeout(timer);
    element.addEventListener('pointerdown', hold);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      clearTimeout(timer);
      element.removeEventListener('pointerdown', hold);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, [arrived, showMap, opening, action.id]);
  // On very short screens this page scrolls, and up and down must keep doing that.
  useEffect(() => {
    const element = body.current;
    if (!place || !element) return;
    const observer = new ResizeObserver(() => setFits(element.scrollHeight <= element.clientHeight + 1));
    observer.observe(element);
    return () => observer.disconnect();
  }, [place]);
  const canSwipe = paging && fits;
  useEffect(() => {
    if (!canSwipe) return;
    const timer = setTimeout(() => { if (takeHint()) setNotice('Swipe up or down for more journeys'); }, 900);
    return () => clearTimeout(timer);
  }, [canSwipe]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  // The next journey replaces this page. If it did not open, this one is usable again.
  useEffect(() => {
    if (opening) return;
    turning.current = false;
    if (body.current) { body.current.style.transform = ''; body.current.style.opacity = ''; }
  }, [opening]);

  function turn(step: Step) {
    const element = body.current;
    if (!element || !place || turning.current) return;
    const id = step === 1 ? place.next : place.previous;
    if (!id) { element.style.transform = ''; setNotice(step === 1 ? 'End of these results' : 'First journey in these results'); return; }
    turning.current = true; stopWait.current?.(); setNotice('');
    const open = () => { setArrival(id, step); openJourney(() => router.replace(searchResultHref(id))); };
    if (still()) { open(); return; }
    const away = { transform: `translateY(${-step * 24}%)`, opacity: '0.3' };
    element.animate([{ transform: element.style.transform || 'none', opacity: 1 }, away], { duration: 150, easing: 'ease-in' }).onfinish = () => { Object.assign(element.style, away); open(); };
  }

  useLayoutEffect(() => {
    leaving.current?.cancel(); leaving.current = null;
    if (card.current) card.current.style.transform = '';
  }, [index]);

  // Like the app, going forward from the last stop returns to the first.
  function move(direction: 1 | -1) {
    const element = card.current, target = direction === 1 && index === count - 1 ? 0 : index + direction;
    if (!element || leaving.current) return;
    if (target < 0 || target === index) { element.style.transform = ''; return; }
    if (still()) { setIndex(target); return; }
    const animation = element.animate([{ transform: element.style.transform || 'none' }, { transform: `translateX(${-direction * (element.offsetWidth + 60)}px) rotate(${-direction * 8}deg)` }], { duration: 210, easing: 'ease-out', fill: 'forwards' });
    leaving.current = animation;
    animation.onfinish = () => setIndex(target);
  }
  function down(event: PointerEvent) {
    swiped.current = false;
    press.current = event.isPrimary && event.button === 0 && !leaving.current && !turning.current ? { x: event.clientX, y: event.clientY, dx: 0, dy: 0, swiping: null } : null;
  }
  function drag(event: PointerEvent<HTMLDivElement>) {
    const from = press.current;
    if (!from || !event.isPrimary) return;
    from.dx = event.clientX - from.x; from.dy = event.clientY - from.y;
    const across = Math.abs(from.dx), along = Math.abs(from.dy);
    if (!from.swiping) {
      if (canSwipe && along > 14 && along > across * 1.7) from.swiping = 'journeys';
      else if (across >= 10 && across >= along * 1.5) from.swiping = 'stops';
      else return;
      swiped.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (still()) return;
    if (from.swiping === 'journeys') { if (body.current) body.current.style.transform = `translateY(${Math.max(-110, Math.min(110, from.dy * 0.45))}px)`; }
    else event.currentTarget.style.transform = `translateX(${from.dx}px) rotate(${Math.max(-8, Math.min(8, from.dx / 50))}deg)`;
  }
  function up(event: PointerEvent<HTMLDivElement>) {
    const from = press.current;
    press.current = null;
    if (!from?.swiping) return;
    if (from.swiping === 'journeys') {
      if (event.type === 'pointerup' && canSwipe && Math.abs(from.dy) >= 65) turn(from.dy < 0 ? 1 : -1);
      else if (body.current) body.current.style.transform = '';
      return;
    }
    if (event.type === 'pointerup' && Math.abs(from.dx) >= 50) move(from.dx < 0 ? 1 : -1);
    else event.currentTarget.style.transform = '';
  }
  // The click that ends a swipe must not open the story.
  function click(event: MouseEvent) { if (swiped.current && event.detail !== 0) { event.preventDefault(); event.stopPropagation(); } swiped.current = false; }

  // Other stops, other cards: a card still flying off must not decide which one comes next.
  function showTrip(ids: string[] | null, next = 0) {
    leaving.current?.cancel(); leaving.current = null;
    if (card.current) card.current.style.transform = '';
    toStart.current = !!ids && (!trip || panel === 'pick' || ids.length === 1);
    setTrip(ids); setIndex(next); setPanel(null);
  }
  const select = (id: string) => { const next = sorted.findIndex(item => item.id === id); if (next >= 0) setIndex(next); };
  const name = <><CreatorAvatar name={creator.name} src={creator.avatar} /><span>{creator.name}</span></>;
  const steps = <div className={styles.progress}>
    <p aria-live="polite">{count ? `Stop ${index + 1} of ${count}` : 'No stops yet'}{stop?.dayNumber != null && ` · Day ${stop.dayNumber}`}</p>
    <div><button type="button" aria-label="Previous stop" disabled={index === 0} onClick={() => move(-1)}>←</button><button type="button" aria-label={count > 1 && index === count - 1 ? 'Return to first stop' : 'Next stop'} disabled={count < 2} onClick={() => move(1)}>→</button></div>
  </div>;

  const screen = (actions: Actions | null) => <>
    <div ref={body} className={styles.body}>
      <div className={styles.map}>
        {isPhone && showMap && <PhoneJourneyMap stops={sorted} selectedId={stop?.id ?? null} onSelect={select} fitVersion={fitVersion} buddy />}
        <div className={styles.shade} />
        <div className={styles.top}>
          <button type="button" aria-label={trip ? 'Back to the whole journey' : 'Go back'} onClick={() => { if (trip) showTrip(null); else if (window.history.length > 1) router.back(); else router.push('/discover'); }}><span><Icon name="back" /></span></button>
          {/* Not an h1 tag: the website layout in the same document already has it. */}
          <p role="heading" aria-level={1} className={styles.title}>{action.title}</p>
          <button type="button" aria-label="Show the whole journey on the map" onClick={() => setFitVersion(version => version + 1)}><span><Icon name="fit" /></span></button>
        </div>
      </div>
      <section aria-label="Journey stops" className={styles.stops}>
        {paging && <div className="sr-only"><button type="button" onClick={() => turn(-1)}>Previous journey</button><button type="button" onClick={() => turn(1)}>Next journey</button></div>}
        {steps}
        <div className={styles.deck}>
          {sorted.slice(index + 1, index + 3).reverse().map((item, place, rear) => <div key={item.id} aria-hidden="true" className={`${styles.rear} ${place === rear.length - 1 ? styles.next : ''}`}><StopArt stop={item} number={sorted.indexOf(item) + 1} hidden /></div>)}
          <div ref={card} data-testid="phone-stop-card" onPointerDown={down} onPointerMove={drag} onPointerUp={up} onPointerCancel={up} onClickCapture={click} className={canSwipe ? `${styles.card} ${styles.pages}` : styles.card}>
            <div className={styles.photo}>
              {stop && <button type="button" aria-label={`View stop ${index + 1}: ${stop.name}`} onClick={() => setPanel('story')} className={styles.photoButton}><StopArt key={stop.id} stop={stop} number={index + 1} /></button>}
              {actions && <Rail actions={actions} isPublic={action.isPublic} />}
            </div>
            {stop ? <button type="button" aria-label={`Read stop ${index + 1}: ${stop.name}`} onClick={() => setPanel('story')} className={styles.caption}>
              <strong>{stop.name}</strong><span className={styles.text}>{stop.description.trim() || ' '}</span>
              <span className={styles.read}>{stop.rating != null && Number.isFinite(stop.rating) ? `★ ${stop.rating.toFixed(1)}/5 · ` : ''}Read story ↗</span>
            </button> : <div className={styles.caption}><strong>Places still to come</strong><span className={styles.text}>The creator has not added stops yet.</span></div>}
            <div className={styles.foot}>
              {creator.username ? <Link href={`/profile/${encodeURIComponent(creator.username)}`} aria-label={`View creator profile: ${creator.name}`} className={styles.creator}>{name}</Link> : <span className={styles.creator}>{name}</span>}
              {trip ? count > 1 && stop && <button key="remove" type="button" aria-label={`Remove ${stop.name} from this trip`} onClick={() => showTrip(trip.filter(id => id !== stop.id), Math.min(index, count - 2))}>Remove</button>
                : action.isPublic && <button key="remix" type="button" disabled={!actions || !count && actions.disabled} onClick={() => { if (count) setPanel('remix'); else actions?.act('copy'); }}>Remix</button>}
              <button type="button" aria-label="About this journey" onClick={() => setPanel('about')}>About</button>
            </div>
          </div>
        </div>
      </section>
    </div>
    <div className={styles.start}>
      {trip && <div className={styles.trip}><p role="status">Your trip · {count} of {all.length} stops</p><button type="button" onClick={() => setPanel('pick')}>Pick again</button></div>}
      {source && !trip && <Link prefetch={false} href={`/journey/${source.id}`} className={styles.credit}><span>Remixed from {source.title}</span></Link>}
      {action.isPublic ? <a ref={start} href={travelHref(action.id, sorted.map(item => item.id), all.length)}>{trip ? `Start with ${count} ${count === 1 ? 'stop' : 'stops'} →` : 'Start Journey →'}</a> : <Link href={`/create?draft=${encodeURIComponent(action.id)}`}>Private draft · Continue editing →</Link>}
    </div>
    {panel === 'remix' && actions && <Panel title="Make this journey yours" onClose={() => setPanel(null)}><RemixChoices onPick={() => setPanel('pick')} copyDisabled={actions.disabled} onCopy={() => { setPanel(null); actions.act('copy'); }} /></Panel>}
  </>;

  return <div data-phone-screen className={styles.screen}>
    {isPhone ? <Live action={action}>{screen}</Live> : screen(null)}
    {notice && <p role="status" className={styles.toast}>{notice}</p>}
    {isPhone && panel === 'about' && <Panel title="About this journey" onClose={() => setPanel(null)}>{about}</Panel>}
    {isPhone && panel === 'pick' && <Panel title="Pick stops" onClose={() => setPanel(null)}><PickStops stops={all} onDone={ids => showTrip(ids)} /></Panel>}
    {isPhone && panel === 'story' && stop && <Panel title={`Stop ${index + 1} of ${count}`} onClose={() => setPanel(null)}>
      {stop.photo && <div className={styles.storyPhoto}><StopArt key={stop.id} stop={stop} number={index + 1} /></div>}
      <div className="space-y-2 break-words">
        {stop.dayNumber != null && <p className="text-xs font-semibold tracking-wider text-accent uppercase">Day {stop.dayNumber}</p>}
        <h3 className="text-2xl font-semibold tracking-tight">{stop.name}</h3>
        {stop.rating != null && Number.isFinite(stop.rating) && <p className="text-xs text-muted">Stop rating: {stop.rating.toFixed(1)} / 5</p>}
        <p className="whitespace-pre-line text-base leading-7 text-muted">{stop.description.trim() || 'No description has been added for this stop.'}</p>
      </div>
      {count > 1 && <div className={styles.storyNav}><button type="button" disabled={index === 0} onClick={() => setIndex(index - 1)}>← Previous</button><button type="button" disabled={index === count - 1} onClick={() => setIndex(index + 1)}>Next →</button></div>}
    </Panel>}
  </div>;
}
