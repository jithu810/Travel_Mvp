'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import styles from './buddy-scene.module.css';

// The app's empty-journey scene: same spots, order, lines and timing.
const [start, middle, end] = [38, 148, 258];
const clips = ['idle', 'walk', 'run', 'wave', 'camera'] as const;
type Step = { clip: typeof clips[number]; from: number; to: number; duration: number; line?: string; photo?: boolean };
const steps: Step[] = [
  { clip: 'idle', from: start, to: start, duration: 2600, line: 'Where shall we go first?' },
  { clip: 'walk', from: start, to: middle, duration: 2600 },
  { clip: 'camera', from: middle, to: middle, duration: 3200, line: 'I’ll keep your photos here.', photo: true },
  { clip: 'run', from: middle, to: end, duration: 1500, photo: true },
  { clip: 'wave', from: end, to: end, duration: 3200, line: 'Add your first stop!', photo: true },
  { clip: 'idle', from: end, to: end, duration: 1500, photo: true },
  { clip: 'run', from: end, to: start, duration: 2400 },
];

/** Buddy shows what an empty journey is for. Decorative; with reduced motion he stands still. */
export function BuddyScene() {
  const [index, setIndex] = useState(0);
  const step = steps[index];
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const next = setTimeout(() => setIndex((index + 1) % steps.length), steps[index].duration);
    return () => clearTimeout(next);
  }, [index]);
  const moving = step.from !== step.to;
  const align = step.to === start ? 'flex-start' : step.to === middle ? 'center' : 'flex-end';
  return <div aria-hidden="true" data-buddy-scene className={styles.box}><div className={styles.scene}>
    <i className={styles.path} />
    {[start, middle, end].map(spot => <i key={spot} className={styles.pin} style={{ left: spot - 10 }} />)}
    {step.photo && <div className={styles.picture}><div className={styles.sky}><i className={styles.sun} /><i className={styles.hill} /></div></div>}
    {step.line && <div className={styles.speech} style={{ justifyContent: align }}><b>{step.line}</b></div>}
    <div className={styles.buddy} style={{ transform: `translateX(${step.to}px)`, transitionDuration: moving ? `${step.duration}ms` : '0ms' } as CSSProperties}>
      {/* Every sheet stays mounted so a change of movement never flashes an empty frame. They all face left. */}
      {clips.map(clip => <i key={clip} className={`${styles.clip} ${styles[clip]} ${clip === step.clip ? styles.on : ''} ${step.to > step.from ? styles.flip : ''}`} />)}
    </div>
  </div></div>;
}
