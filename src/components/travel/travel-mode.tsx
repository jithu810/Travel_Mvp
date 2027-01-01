'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { JourneyMap } from '@/components/map/journey-map';
import { StopPhoto } from '@/components/journey/stop-photo';
import { travelHref } from '@/lib/journey/pick-stops';
import { hasCoordinates, orderedStops } from '@/lib/journey/map-data';
import type { JourneyDetail, JourneyStop } from '@/lib/journey/types';
import { newTravelSession, otherTravelSession, restoreTravelSession, transitionTravel, travelStorageKey, type TravelEvent } from '@/lib/travel/session';
import { TravelDialog } from './travel-dialog';
import { arrivalEvent, distanceMeters, formatDistance } from '@/lib/travel/location';
import { useTravelLocation } from './use-travel-location';
import { GpsStatus } from './gps-status';
import { useTravelNavigation } from './use-travel-navigation';
import { NavigationPanel } from './navigation-panel';
import { useTravelTrack } from './use-travel-track';
import type { Transportation } from '@/lib/travel/navigation';

const primary = 'min-h-12 rounded-full bg-brand px-6 text-sm font-semibold text-white disabled:opacity-50';
const ARRIVAL_FEEDBACK_MS = 6_000;
const secondary = 'min-h-12 rounded-full border border-line bg-surface px-5 text-sm font-semibold text-accent';

/** `picked`: the stops chosen for this trip; without it the trip has all of them. `missing`: chosen stops the creator has since removed. */
export function TravelMode({ journey, picked = null, missing = 0 }: { journey: JourneyDetail; picked?: JourneyStop[] | null; missing?: number }) {
  const allIds = useMemo(() => orderedStops(journey.stops).map(stop => stop.id), [journey.stops]);
  const stops = useMemo(() => orderedStops(picked ?? journey.stops), [journey.stops, picked]);
  const stopIds = useMemo(() => stops.map(stop => stop.id), [stops]);
  const [session, setSession] = useState(() => newTravelSession(journey.id, stopIds));
  const sessionRef = useRef(session);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState('');
  const [leaveRoute, setLeaveRoute] = useState(false);
  const [asking, setAsking] = useState<'route' | 'trip' | null>(null);
  const [underWay, setUnderWay] = useState<string[] | null>(null);
  const [arrival, setArrival] = useState<{ stopId: string; message: string } | null>(null);
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [detail, setDetail] = useState<JourneyStop | null>(null);
  const [ending, setEnding] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [transportation, setTransportation] = useState<Transportation>('driving');
  const [showProgress, setShowProgress] = useState(false);
  const expandButton = useRef<HTMLButtonElement>(null);
  const mapFrame = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!expanded) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) { setExpanded(false); expandButton.current?.focus(); } };
    window.addEventListener('keydown', escape);
    return () => { document.body.style.overflow = overflow; window.removeEventListener('keydown', escape); };
  }, [expanded]);
  const key = travelStorageKey(journey.id);
  const track = useTravelTrack(journey.id, session.status, ready);
  const gps = useTravelLocation(ready && track.ready && session.status === 'ACTIVE', fix => {
    track.accept(fix);
    const event = arrivalEvent(sessionRef.current, stops, fix);
    if (event) send(event, 'gps');
    return sessionRef.current.status === 'ACTIVE';
  });

  useEffect(() => { if (gps.status !== 'AVAILABLE' && gps.status !== 'REQUESTING') track.gap(); }, [gps.status, track]);

  useEffect(() => {
    const timer = setTimeout(() => {
      const fresh = newTravelSession(journey.id, stopIds);
      sessionRef.current = fresh;
      setSession(fresh);
      try {
        const raw = sessionStorage.getItem(key);
        if (raw) {
          const restored = restoreTravelSession(raw, journey.id, stopIds);
          if (restored) { sessionRef.current = restored; setSession(restored); }
          else {
            const other = otherTravelSession(raw, journey.id, stopIds);
            // Not ready: nothing is recorded or stored until that trip has ended.
            if (other && ['ACTIVE', 'PAUSED'].includes(other.status)) { setUnderWay(other.stopIds); return; }
            sessionStorage.removeItem(key); if (!other) setNotice('The previous simulation was outdated or invalid. Start a fresh preview.'); }
        }
      } catch { setStorageAvailable(false); }
      setReady(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [key, journey.id, stopIds]);

  useEffect(() => {
    if (!arrival) return;
    const timer = setTimeout(() => setArrival(null), ARRIVAL_FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [arrival]);

  function send(event: TravelEvent, source: 'manual' | 'gps' = 'manual') {
    const previous = sessionRef.current;
    const next = transitionTravel(previous, event);
    sessionRef.current = next;
    if (next.status !== 'ACTIVE') gps.stop();
    track.change(previous.status, next.status);
    setSession(next);
    if (event.type === 'START' || event.type === 'RESUME') mapFrame.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
    setNotice('');
    setArrival(event.type === 'COMPLETE_STOP' && next !== previous ? { stopId: event.stopId, message: `${stops.find(stop => stop.id === event.stopId)?.name || 'Stop'}${source === 'gps' ? ' reached. Arrival detected by GPS.' : ' marked complete manually.'}` } : null);
    try { sessionStorage.setItem(key, JSON.stringify(next)); } catch { setStorageAvailable(false); }
  }

  const count = session.completedIds.length;
  const next = stops[count];
  const navigationInput = useMemo(() => ({ status: session.status, destination: next, fix: gps.fix, transportation }), [session.status, next, gps.fix, transportation]);
  const navigation = useTravelNavigation(navigationInput);
  const finished = session.status === 'COMPLETED';
  const cancelled = session.status === 'CANCELLED';
  const progress = useMemo(() => ({ completedIds: session.completedIds, currentId: finished || cancelled ? null : stops[session.completedIds.length]?.id || null }), [session.completedIds, stops, finished, cancelled]);
  // A route from the trip before this one is saved first: starting replaces it in this tab, so losing it is the traveler's choice.
  const savingLast = session.status === 'NOT_STARTED' && !leaveRoute && !!track.track?.ownerId && track.sync !== 'saved';
  const { retry: saveTrack } = track, saveLast = useRef(saveTrack);
  useEffect(() => { saveLast.current = saveTrack; });
  useEffect(() => { if (savingLast) saveLast.current(); }, [savingLast]);
  const percentage = stops.length ? Math.round(count / stops.length * 100) : 0;

  // The same stops in the same order as the journey has now; otherwise the old trip can't be opened again.
  const canContinue = !!underWay && underWay.join() === allIds.filter(id => underWay.includes(id)).join();
  function endUnderWay() {
    try { sessionStorage.removeItem(key); } catch { setStorageAvailable(false); }
    setAsking(null); setUnderWay(null); setReady(true);
  }
  if (underWay) return <article data-testid="travel-under-way" className="mx-auto max-w-lg space-y-4">
    <h1 className="break-words text-2xl font-semibold tracking-tight">You already have a trip under way</h1>
    <p className="leading-7 text-muted">{canContinue ? `This tab is following ${underWay.length} of the ${allIds.length} stops of ${journey.title}. Continue that trip, or end it to start this one.` : `The stops of ${journey.title} have changed since you started, so that trip can’t continue. End it to start with the stops as they are now.`}</p>
    <div className="flex flex-wrap gap-3">{canContinue && <a href={travelHref(journey.id, underWay, allIds.length)} className={primary + ' inline-flex items-center'}>Continue that trip</a>}<button type="button" onClick={() => setAsking('trip')} className={canContinue ? secondary : primary}>End that trip</button><Link href={`/journey/${encodeURIComponent(journey.id)}`} className={secondary + ' inline-flex items-center'}>Back to Journey</Link></div>
    {asking === 'trip' && <TravelDialog title="End that trip?" onClose={() => setAsking(null)}><p className="mt-4 text-sm leading-7 text-muted">Its completed stops are cleared from this tab. The original journey stays unchanged.</p><div className="mt-5 flex flex-wrap gap-3"><button type="button" onClick={endUnderWay} className={primary}>Confirm End</button><button type="button" onClick={() => setAsking(null)} className={secondary}>Keep that trip</button></div></TravelDialog>}
  </article>;

  return <article data-testid="travel-mode" data-state={session.status} className="space-y-6 sm:space-y-8">
    <header><div className="flex flex-wrap items-center justify-between gap-2"><Link href={`/journey/${encodeURIComponent(journey.id)}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-accent">← Back to Journey</Link><p className="text-xs font-semibold text-accent">Travel Mode · GPS assisted</p></div><h1 className="break-words text-xl font-semibold tracking-tight sm:text-2xl">{journey.title}</h1>{picked && <p data-testid="picked-stops" className="mt-1 text-sm text-muted">Your trip · {stops.length} of {allIds.length} stops{missing > 0 && `. ${missing === 1 ? 'One stop you picked is' : `${missing} stops you picked are`} no longer in this journey.`}</p>}</header>
    <section ref={mapFrame} aria-label="Travel map and navigation" role={expanded ? 'dialog' : undefined} aria-modal={expanded || undefined} data-testid="travel-map-frame" data-expanded={expanded} onKeyDown={event => {
      if (!expanded || event.key !== 'Tab') return;
      const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], summary, [tabindex="0"]')].filter(element => element.getClientRects().length);
      const first = buttons[0], last = buttons.at(-1);
      if (first && last && (event.shiftKey ? document.activeElement === first : document.activeElement === last)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
    }} className={`travel-map-frame ${expanded ? 'is-expanded' : ''}`}>
      <JourneyMap stops={stops} selectedId={progress.currentId} onSelect={id => setDetail(stops.find(stop => stop.id === id) || null)} story progress={progress} locationEnabled currentLocation={gps.fix} navigationRoute={navigation.route?.geometry} travelledTrack={track.geometry} navigationMode travelStatus={session.status}/>
      <div className="travel-map-hud">
        <NavigationPanel navigation={navigation} destination={next} status={session.status} fix={gps.fix} gpsStatus={gps.status} retry={navigation.retry} transportation={transportation} compact/>
        <div className="mt-1 flex items-center gap-1 rounded-xl bg-surface/95 p-1 shadow" aria-label="Transportation">
          {(['driving', 'walking'] as const).map(mode => <button key={mode} type="button" aria-pressed={transportation === mode} onClick={() => setTransportation(mode)} className={`min-h-11 min-w-0 flex-1 rounded-lg px-1 text-xs font-semibold whitespace-nowrap ${transportation === mode ? 'bg-brand text-white' : 'text-accent'}`}>{mode === 'driving' ? '🚗 Driving' : '🚶 Walking'}</button>)}
          <button ref={expandButton} type="button" aria-label={expanded ? 'Collapse map' : 'Expand map'} title={expanded ? 'Collapse map' : 'Expand map'} aria-expanded={expanded} onClick={() => setExpanded(value => !value)} className="min-h-11 min-w-11 rounded-lg text-lg font-semibold text-accent">{expanded ? '↙' : '⛶'}</button>
        </div>
        {session.status === 'NOT_STARTED' && stops.length > 0 && <button type="button" disabled={!ready || !track.ready || savingLast} onClick={() => send({ type: 'START' })} className={primary + ' mt-1 w-full shadow'}>{savingLast && track.sync === 'pending' ? 'Saving your last route…' : 'Start Journey'}</button>}
        {savingLast && <div className="mt-1 rounded-xl bg-surface/95 px-3 py-1 text-xs leading-5 shadow"><p role="status">{track.sync === 'pending' ? 'The route of your last trip isn’t saved yet. It needs a connection.' : 'The route of your last trip couldn’t be saved. Logging in again may help.'}</p><div className="flex flex-wrap gap-x-4">{track.sync === 'pending' && <button type="button" onClick={track.retry} className="min-h-11 font-semibold text-accent">Try again</button>}<button type="button" onClick={() => setAsking('route')} className="min-h-11 font-semibold text-accent">Start without it</button></div></div>}
      </div>
      <div className="travel-map-bottom">
        {arrival && <p role="status" className="mb-1 rounded-xl bg-inset p-2 text-sm font-semibold text-accent">✓ {arrival.message}</p>}
        <div className="flex items-center justify-between gap-2 rounded-xl bg-surface/95 px-3 shadow">
          <span className="text-xs font-semibold text-accent">GPS · {session.status === 'ACTIVE' ? gps.status.toLowerCase().replaceAll('_', ' ') : session.status.toLowerCase().replaceAll('_', ' ')}</span>
          {session.status === 'ACTIVE' && ['DENIED', 'UNAVAILABLE', 'TIMEOUT', 'INVALID', 'STALE'].includes(gps.status) && <button type="button" onClick={gps.retry} className="min-h-11 text-xs font-semibold text-accent">{gps.status === 'DENIED' ? 'Check location permission' : 'Retry GPS'}</button>}
          <button type="button" aria-expanded={showProgress} aria-controls="map-stop-progress" onClick={() => setShowProgress(value => !value)} className="min-h-11 text-xs font-semibold text-accent">{count}/{stops.length} stops · {showProgress ? 'Hide progress' : 'Show progress'}</button>
        </div>
        {showProgress && <section id="map-stop-progress" aria-label="Map stop progress" className="max-h-[25dvh] overflow-y-auto rounded-xl bg-surface p-3 shadow"><ol>{stops.map((stop, index) => <li key={stop.id}><button type="button" onClick={() => setDetail(stop)} className="min-h-11 w-full text-left text-sm">{index < count ? '✓ Completed' : index === count && !finished && !cancelled ? '→ Current' : '○ Upcoming'} · {stop.name}</button></li>)}</ol></section>}
        {stops.length > 0 && !finished && !cancelled && session.status !== 'NOT_STARTED' && <section aria-label="Travel controls" className="mt-1 rounded-xl bg-surface/95 p-2 shadow"><div className="flex flex-wrap gap-2">
          {session.status === 'ACTIVE' && <><button type="button" onClick={() => next && send({ type: 'COMPLETE_STOP', stopId: next.id })} className={secondary + ' flex-1'}>Mark Stop Complete</button><button type="button" onClick={() => send({ type: 'PAUSE' })} className={primary}>Pause Journey</button></>}
          {session.status === 'PAUSED' && <button type="button" onClick={() => send({ type: 'RESUME' })} className={primary + ' flex-1'}>Resume Journey</button>}
          <button type="button" onClick={() => setEnding(true)} className="min-h-11 px-2 text-sm font-semibold text-muted underline">End Journey</button>
        </div></section>}
      </div>
    </section>
    <div aria-label="Map legend" className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted"><span>● Blue dot: you are here</span><span>━ Blue: live road route</span><span>━ Purple: travelled track</span><span>┄ Green: planned journey</span></div>
    <section aria-label="Travelled track" data-testid="travel-track" data-points={track.track?.points.length || 0} data-segments={track.track?.points.length ? track.track.points.at(-1)![4] + 1 : 0} data-sync={track.sync} className="rounded-2xl border border-line bg-surface p-4 text-sm leading-6">
      <p className="font-semibold text-accent">Your travelled track · private</p>
      <p>{!track.ready ? 'Checking private track recovery…' : track.ownerId ? !track.track ? 'When you start, accepted GPS movement will be buffered here and saved privately to your account.' : track.sync === 'saved' ? 'Your travelled route is saved privately to your account.' : track.sync === 'conflict' ? 'Private sync stopped. Your track is retained in this tab; another session or account change needs review.' : 'Your route is buffered in this tab. Private account sync is pending.' : 'Your travelled route remains in memory in this tab and is not saved to an account. Refreshing clears it.'}</p>
      {track.track && <p data-testid="track-statistics" className="mt-2 font-semibold">Travelled distance: {formatDistance(track.distance)} · Elapsed duration: {Math.max(0, Math.floor(((track.track.endedAt ?? Date.now()) - track.track.startedAt) / 60_000))} min · {track.track.status.toLowerCase()}<span className="block text-xs font-normal">Accepted GPS movement within segments · includes paused time · not road distance or driving time</span></p>}
      {track.warning && <p role="status" className="mt-2 text-warning">{track.warning}</p>}
      {(finished || cancelled) && track.track?.ownerId && track.sync !== 'saved' && <p className="mt-2 text-warning">Sync this private track before resetting for another trip, so unsaved history is retained.</p>}
      {track.limited && <p role="status" className="mt-2 text-warning">This trip reached the recording limit. The recorded portion is retained; navigation and arrivals continue.</p>}
      {track.track?.ownerId && track.sync === 'pending' && <button type="button" onClick={track.retry} className="min-h-11 font-semibold text-accent underline">Retry private sync</button>}
    </section>
    {arrival && <div role="status" data-testid="travel-arrival" className="rounded-2xl border border-accent/20 bg-inset px-4 py-3"><p className="font-semibold text-accent">✓ {arrival.message}</p><p className="mt-1 text-sm text-muted">{finished ? 'All stops complete. Your journey is finished.' : `Next: ${next?.name || 'no remaining stop'}`}</p></div>}
    <GpsStatus status={gps.status} fix={gps.fix} travelStatus={session.status} retry={gps.retry} trackPrivacy hideRetry/>
    {!ready && <p role="status" className="text-sm text-muted">Checking this tab’s simulation…</p>}
    {!storageAvailable && <p role="status" className="rounded-xl bg-warning-surface p-4 text-sm leading-6 text-warning">Browser storage is unavailable. You can still follow this journey, but progress will reset after a refresh.</p>}
    {notice && <p role="status" className="text-sm leading-6 text-accent">{notice}</p>}
    <section aria-label="Travel progress" className="space-y-3"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-xl font-semibold">Journey progress</h2><p data-testid="travel-progress" className="text-sm font-semibold text-accent">{count} / {stops.length} stops · {percentage}%</p></div><p className="text-xs text-muted">{stops.length - count} stops remaining · creator’s order</p><progress aria-label="Completed stops" value={count} max={stops.length || 1} className="h-3 w-full accent-accent"/></section>
    <div className="space-y-6 sm:space-y-8">
    <div className="grid gap-8 lg:grid-cols-2">
      <section aria-label="Current stop" className="space-y-4">
        <h2 className="text-2xl font-semibold">{!stops.length ? 'No stops to follow yet.' : finished ? 'Journey Complete' : cancelled ? 'Journey Ended' : session.status === 'PAUSED' ? 'Journey Paused' : session.status === 'NOT_STARTED' ? 'Ready to start?' : 'Next stop'}</h2>
        {!stops.length ? <p className="leading-7 text-muted">The creator hasn’t added any stops. You can still view the Journey Story or explore another journey.</p> : finished || cancelled ? <><p className="leading-7 text-muted">{finished ? `${count} of ${stops.length} stops completed. Location tracking has stopped.` : 'You ended this local journey session. Location tracking has stopped and the original journey is unchanged.'}</p><p className="break-words text-sm leading-7 text-accent">{stops.map(stop => stop.name).join(' → ')}</p><div className="flex flex-wrap gap-3"><Link href={`/journey/${encodeURIComponent(journey.id)}`} className={primary + ' inline-flex items-center'}>View Journey</Link><Link href="/explore" className={secondary + ' inline-flex items-center'}>Return to Explore</Link><button type="button" disabled={!!track.track?.ownerId && track.sync !== 'saved'} onClick={() => send({ type: 'RESET' })} className="min-h-12 px-3 text-sm font-semibold text-accent underline disabled:opacity-50">Reset journey</button></div></> : <>
          {session.status === 'PAUSED' && <p className="text-sm leading-7 text-muted">{storageAvailable ? 'Your progress is saved in this tab.' : 'Your progress remains on this page.'} Resume when you’re ready.</p>}
          <p className="break-words text-2xl font-semibold text-accent">{next?.name}</p><p className="text-sm text-muted">Stop {count + 1} of {stops.length}{next?.dayNumber != null ? ` · Day ${next.dayNumber}` : ''}</p>
          {next && <button type="button" onClick={() => setDetail(next)} className={secondary}>View Stop</button>}
          {next && !hasCoordinates(next) && <p className="text-sm leading-6 text-warning">GPS arrival detection unavailable for this stop. Complete it manually to continue.</p>}
          {gps.fix && next && hasCoordinates(next) && <p data-testid="next-stop-distance" className="text-lg font-semibold text-accent">{formatDistance(distanceMeters(gps.fix, next))} away <span className="block text-xs font-normal text-muted">Straight-line geographic distance · not road distance{gps.status === 'INACCURATE' ? ' · approximate with low GPS accuracy' : ''}</span></p>}
          {session.status === 'NOT_STARTED' && <p className="text-sm leading-7 text-muted">Journey Buddy uses your location to show where you are, request road directions from Mapbox, and detect arrivals. Location access begins when you start. Follow {stops.length} stops in the creator’s order, or continue manually if GPS is unavailable.</p>}
        </>}
      </section>
      <section aria-label="Ordered travel stops"><h2 className="mb-4 text-xl font-semibold">Your journey</h2><ol className="space-y-2">{stops.map((stop, index) => {
        const status = index < count ? 'Completed' : index === count && !finished && !cancelled ? 'Current / next' : 'Upcoming';
        return <li key={stop.id} data-testid="travel-stop" data-stop-state={status} data-recently-completed={arrival?.stopId === stop.id ? true : undefined}><button type="button" onClick={() => setDetail(stop)} aria-current={status === 'Current / next' ? 'step' : undefined} className={`flex min-h-14 w-full scroll-mb-64 items-start gap-3 rounded-2xl p-3 text-left wide:scroll-mb-48 ${status === 'Current / next' ? 'border border-accent/30 bg-inset' : arrival?.stopId === stop.id ? 'bg-inset/60' : 'hover:bg-inset'}`}><span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface font-bold text-accent">{status === 'Completed' ? '✓' : status === 'Current / next' ? '→' : '○'}</span><span className="min-w-0"><span className="block break-words font-semibold">{stop.name}</span><span className="mt-1 block text-xs text-muted">Stop {index + 1} · {status}</span></span></button></li>;
      })}</ol></section>
    </div>
    </div>
    {detail && <TravelDialog title={detail.name} onClose={() => setDetail(null)}><p className="mt-4 text-sm text-muted">Stop {stops.findIndex(stop => stop.id === detail.id) + 1} of {stops.length}{detail.dayNumber != null ? ` · Day ${detail.dayNumber}` : ''}</p>{detail.description && <p className="mt-4 whitespace-pre-line break-words leading-7 text-muted">{detail.description}</p>}{detail.photo && <StopPhoto key={detail.photo} src={detail.photo} name={detail.name}/>}</TravelDialog>}
    {asking === 'route' && <TravelDialog title="Leave your last route behind?" onClose={() => setAsking(null)}><p className="mt-4 text-sm leading-7 text-muted">The part of it that isn’t saved to your account is lost once you start this trip.</p><div className="mt-5 flex flex-wrap gap-3"><button type="button" onClick={() => { setLeaveRoute(true); setAsking(null); }} className={primary}>Leave it behind</button><button type="button" onClick={() => setAsking(null)} className={secondary}>Keep waiting</button></div></TravelDialog>}
    {ending && <TravelDialog title="End this journey?" onClose={() => setEnding(false)}><p className="mt-4 text-sm leading-7 text-muted">This stops location tracking and ends your local session with {count} of {stops.length} stops complete. The original journey stays unchanged.</p><div className="mt-5 flex flex-wrap gap-3"><button type="button" onClick={() => { send({ type: 'END' }); setEnding(false); }} className={primary}>Confirm End</button><button type="button" onClick={() => setEnding(false)} className={secondary}>Keep Traveling</button></div></TravelDialog>}
  </article>;
}
