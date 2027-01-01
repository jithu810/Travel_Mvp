'use client';

import Image from 'next/image';
import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import type { EditorStop } from '@/lib/journey/editor';
import styles from './phone-editor.module.css';

function StopArt({ src, alt, number }: { src: string | null; alt: string; number: number }) {
  const [failed, setFailed] = useState(false);
  return <span className={styles.art}>{src && !failed
    ? <Image src={src} alt={alt} fill sizes="100vw" draggable={false} unoptimized={src.startsWith('https:')} onError={() => setFailed(true)} className="object-cover" />
    : <span aria-hidden="true" className={styles.number}>{number}</span>}</span>;
}

type Props = {
  stops: EditorStop[]; index: number; photo: (path: string | null) => string | null; disabled: boolean; status: string; actions: ReactNode;
  onSelect: (id: string) => void; onEdit: (stop: EditorStop) => void; onMove: (offset: 1 | -1) => void; onRemove: (stop: EditorStop) => void;
};

/** One swipeable card per stop. Browsing only changes the selection. */
export function StopDeck({ stops, index, photo, disabled, status, actions, onSelect, onEdit, onMove, onRemove }: Props) {
  const card = useRef<HTMLDivElement>(null);
  const leaving = useRef<Animation | null>(null);
  const press = useRef<{ x: number; y: number; dx: number; swiping: boolean } | null>(null), swiped = useRef(false);
  const stop = stops[index], count = stops.length;

  useLayoutEffect(() => {
    leaving.current?.cancel(); leaving.current = null;
    if (card.current) card.current.style.transform = '';
  }, [stop.id]);

  function browse(direction: 1 | -1) {
    const element = card.current, target = stops[index + direction];
    if (!element || leaving.current) return;
    if (!target) { element.style.transform = ''; return; }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { onSelect(target.id); return; }
    const animation = element.animate([{ transform: element.style.transform || 'none' }, { transform: `translateX(${-direction * (element.offsetWidth + 60)}px) rotate(${-direction * 8}deg)` }], { duration: 210, easing: 'ease-out', fill: 'forwards' });
    leaving.current = animation;
    animation.onfinish = () => onSelect(target.id);
  }
  function down(event: PointerEvent) {
    swiped.current = false;
    press.current = event.isPrimary && event.button === 0 && !leaving.current ? { x: event.clientX, y: event.clientY, dx: 0, swiping: false } : null;
  }
  function drag(event: PointerEvent<HTMLDivElement>) {
    const from = press.current;
    if (!from || !event.isPrimary) return;
    from.dx = event.clientX - from.x;
    if (!from.swiping) {
      if (Math.abs(from.dx) < 10 || Math.abs(from.dx) < Math.abs(event.clientY - from.y) * 1.5) return;
      from.swiping = true; swiped.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) event.currentTarget.style.transform = `translateX(${from.dx}px) rotate(${Math.max(-8, Math.min(8, from.dx / 50))}deg)`;
  }
  function up(event: PointerEvent<HTMLDivElement>) {
    const from = press.current;
    press.current = null;
    if (!from?.swiping) return;
    if (event.type === 'pointerup' && Math.abs(from.dx) >= 50) browse(from.dx < 0 ? 1 : -1);
    else event.currentTarget.style.transform = '';
  }
  // The click that ends a swipe must not open the editor.
  function click(event: MouseEvent) { if (swiped.current && event.detail !== 0) { event.preventDefault(); event.stopPropagation(); } swiped.current = false; }

  const meta = [stop.day_number !== null && `Day ${stop.day_number}`, stop.rating !== null && `${stop.rating}/5 ★`, stop.latitude === null ? 'Location needed before publishing' : 'Located'].filter(Boolean).join(' · ');
  return <>
    <div className={styles.progress}>
      <p aria-live="polite">Stop {index + 1} of {count} · {status}</p>
      <div><button type="button" aria-label="Previous stop" disabled={index === 0} onClick={() => browse(-1)}>←</button><button type="button" aria-label="Next stop" disabled={index === count - 1} onClick={() => browse(1)}>→</button></div>
    </div>
    <div className={styles.deck}>
      {stops.slice(index + 1, index + 3).reverse().map((item, place, rear) => <div key={item.id} aria-hidden="true" className={`${styles.rear} ${place === rear.length - 1 ? styles.next : ''}`} />)}
      <div ref={card} data-testid="phone-editor-card" onPointerDown={down} onPointerMove={drag} onPointerUp={up} onPointerCancel={up} onClickCapture={click} className={styles.card}>
        <button type="button" disabled={disabled} aria-label={`Edit stop ${index + 1}: ${stop.name}`} onClick={() => onEdit(stop)} className={styles.cardMain}>
          <span className={styles.photo}><StopArt key={`${stop.id}-${stop.photo_path}`} src={photo(stop.photo_path)} alt={`${stop.name} photo`} number={index + 1} /></span>
          <span className={styles.caption}>
            <strong>{index + 1}. {stop.name}</strong>
            <span className={styles.text}>{stop.description.trim() || ' '}</span>
            <span className={styles.meta}>{meta} · Edit ↗</span>
          </span>
        </button>
        <div className={styles.tools}>
          <button type="button" aria-label={`Move stop ${index + 1} earlier`} disabled={disabled || index === 0} onClick={() => onMove(-1)}>← Earlier</button>
          <button type="button" aria-label={`Move stop ${index + 1} later`} disabled={disabled || index === count - 1} onClick={() => onMove(1)}>Later →</button>
          <button type="button" aria-label={`Remove stop ${index + 1}`} disabled={disabled} onClick={() => onRemove(stop)}>Remove</button>
        </div>
      </div>
      {actions}
    </div>
  </>;
}
