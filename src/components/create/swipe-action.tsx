'use client';

import { useId, useRef, type PointerEvent } from 'react';
import styles from './phone-editor.module.css';

/** Swipe to confirm. It is a plain button underneath, so a tap or Enter does the same. */
export function SwipeAction({ label, hint, disabled, onComplete }: { label: string; hint: string; disabled: boolean; onComplete: () => void }) {
  const id = useId();
  const thumb = useRef<HTMLSpanElement>(null);
  const press = useRef<{ x: number; dx: number; travel: number } | null>(null), dragged = useRef(false);

  function down(event: PointerEvent<HTMLButtonElement>) {
    dragged.current = false;
    if (!event.isPrimary || event.button !== 0 || disabled) return;
    press.current = { x: event.clientX, dx: 0, travel: event.currentTarget.offsetWidth - 56 };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function drag(event: PointerEvent) {
    const from = press.current;
    if (!from || !event.isPrimary) return;
    from.dx = Math.max(0, Math.min(from.travel, event.clientX - from.x));
    if (from.dx > 12) dragged.current = true;
    if (thumb.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) thumb.current.style.transform = `translateX(${from.dx}px)`;
  }
  function up(event: PointerEvent) {
    const from = press.current;
    press.current = null;
    if (thumb.current) thumb.current.style.transform = '';
    if (from && event.type === 'pointerup' && from.dx >= Math.max(72, from.travel * 0.75)) onComplete();
  }
  return <button type="button" disabled={disabled} aria-labelledby={`${id}-label`} aria-describedby={`${id}-hint`} className={styles.swipe}
    onPointerDown={down} onPointerMove={drag} onPointerUp={up} onPointerCancel={up}
    // The click that ends a drag is ignored: the release above already decided.
    onClick={event => { if (!dragged.current || event.detail === 0) onComplete(); dragged.current = false; }}>
    <span ref={thumb} aria-hidden="true" className={styles.thumb}>→</span>
    <span id={`${id}-label`} className={styles.swipeLabel}>{label}</span>
    <span id={`${id}-hint`} className={styles.swipeHint}>{hint}</span>
  </button>;
}
