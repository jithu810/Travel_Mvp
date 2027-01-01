'use client';

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { decide, emptySelection, undo } from '@/lib/journey/pick-stops';
import type { JourneyStop } from '@/lib/journey/types';
import { StopArt } from './stop-art';
import styles from './pick-stops.module.css';

const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const SWIPE = 70;

/** What Remix offers, as in the app: a trip for now, or a saved private copy. */
export function RemixChoices({ onPick, onCopy, copyDisabled }: { onPick: () => void; onCopy: () => void; copyDisabled: boolean }) {
  return <>
    <button type="button" onClick={onPick} className={styles.choice}><strong>Pick stops for this trip</strong><span>Choose which stops to visit now. Your choice isn’t saved to your account; it lasts for this trip.</span></button>
    <button type="button" disabled={copyDisabled} onClick={onCopy} className={styles.choice}><strong>Save an editable copy</strong><span>Creates a private draft in your account that you can edit. Needs a login.</span></button>
  </>;
}

/** One stop at a time: swipe up or Select to keep it, swipe down or Discard to leave it out. */
export function PickStops({ stops, onDone }: { stops: JourneyStop[]; onDone: (ids: string[]) => void }) {
  const [selection, setSelection] = useState(emptySelection);
  const card = useRef<HTMLDivElement>(null), done = useRef<HTMLButtonElement>(null), back = useRef<HTMLButtonElement>(null);
  const press = useRef<{ x: number; y: number; dy: number; swiping: boolean } | null>(null), leaving = useRef<Animation | null>(null);
  const { cursor, decisions } = selection, stop = stops[cursor];
  const picked = stops.filter(item => decisions[item.id]), discarded = cursor - picked.length;

  function lean(dy: number) {
    const element = card.current;
    if (!element) return;
    element.style.transform = dy && !still() ? `translateY(${dy}px)` : '';
    for (const [name, amount] of [['select', -dy], ['discard', dy]] as const) element.querySelector<HTMLElement>(`[data-stamp="${name}"]`)!.style.opacity = String(Math.max(0, Math.min(1, amount / SWIPE)));
  }
  useLayoutEffect(() => { leaving.current?.cancel(); leaving.current = null; press.current = null; lean(0); }, [cursor]);
  useEffect(() => { if (!stop) (done.current?.disabled ? back : done).current?.focus(); }, [stop]);

  function choose(keep: boolean) {
    const element = card.current;
    if (!element || leaving.current) return;
    const next = () => setSelection(state => decide(state, stops, keep));
    if (still()) { next(); return; }
    const animation = element.animate([{ transform: element.style.transform || 'none', opacity: 1 }, { transform: `translateY(${keep ? -110 : 110}%) rotate(${keep ? 6 : -6}deg)`, opacity: 0 }], { duration: 210, easing: 'ease-out', fill: 'forwards' });
    leaving.current = animation;
    animation.onfinish = next;
  }
  function down(event: PointerEvent) {
    press.current = event.isPrimary && event.button === 0 && !leaving.current ? { x: event.clientX, y: event.clientY, dy: 0, swiping: false } : null;
  }
  function drag(event: PointerEvent<HTMLDivElement>) {
    const from = press.current;
    if (!from || !event.isPrimary) return;
    from.dy = event.clientY - from.y;
    if (!from.swiping) {
      if (Math.abs(from.dy) < 10 || Math.abs(from.dy) < Math.abs(event.clientX - from.x) * 1.2) return;
      from.swiping = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    lean(from.dy);
  }
  function up(event: PointerEvent) {
    const from = press.current;
    press.current = null;
    if (!from?.swiping) return;
    if (event.type === 'pointerup' && Math.abs(from.dy) >= SWIPE) choose(from.dy < 0);
    else lean(0);
  }

  return <div className={styles.pick}>
    <p className={styles.intro}>Choose the places you want to visit on this trip. The original journey stays unchanged.</p>
    <p aria-live="polite" className={styles.progress}><strong>{stop ? `Stop ${cursor + 1} of ${stops.length}` : `All ${stops.length} stops decided`}</strong><span>{picked.length} selected · {discarded} discarded</span></p>
    <div className={styles.deck}>
      {stop ? <>
        {cursor < stops.length - 1 && <div aria-hidden="true" className={styles.rear} />}
        <div ref={card} data-testid="pick-stop-card" onPointerDown={down} onPointerMove={drag} onPointerUp={up} onPointerCancel={up} className={styles.card}>
          <div className={styles.photo}><StopArt key={stop.id} stop={stop} number={cursor + 1} /></div>
          <div className={styles.text}>{stop.dayNumber != null && <small>Day {stop.dayNumber}</small>}<h3>{stop.name}</h3><p>{stop.description.trim() || 'No description has been added for this stop.'}</p></div>
          <span aria-hidden="true" data-stamp="select" className={`${styles.stamp} ${styles.select}`}>SELECT</span><span aria-hidden="true" data-stamp="discard" className={`${styles.stamp} ${styles.discard}`}>DISCARD</span>
        </div>
      </> : <div className={styles.done}><h3>{picked.length ? 'Your stops, your journey' : 'No stops selected'}</h3><p>{picked.length ? 'See your stops on the map, in the creator’s order, before you start.' : 'Select at least one stop to travel. Use Undo to change your choices.'}</p></div>}
    </div>
    <p className={styles.hint}>{stop ? 'Swipe up to select · Swipe down to discard' : ' '}</p>
    <div className={styles.actions}>
      {stop && <button type="button" aria-label={`Discard ${stop.name}`} onClick={() => choose(false)}>Discard</button>}
      <button key="undo" ref={back} type="button" disabled={!cursor} onClick={() => { if (!leaving.current) setSelection(state => undo(state, stops)); }} className={styles.undo}>Undo</button>
      {stop ? <button key="select" type="button" aria-label={`Select ${stop.name}`} onClick={() => choose(true)} className={styles.main}>Select</button>
        : <button key="done" ref={done} type="button" disabled={!picked.length} onClick={() => onDone(picked.map(item => item.id))} className={styles.main}>See my trip</button>}
    </div>
  </div>;
}
