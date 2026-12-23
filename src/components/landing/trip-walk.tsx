'use client';

import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import styles from './landing.module.css';

const stops = [
  { name: 'Tea Museum', day: 'Day 1', text: 'Start with how the leaves on these hills end up in your cup.' },
  { name: 'Mattupetty', day: 'Day 1', text: 'A dam and a quiet lake, with tea slopes on the way up.' },
  { name: 'Echo Point', day: 'Day 2', text: 'Call out across the water and wait for the answer.' },
  { name: 'Top Station', day: 'Day 3', text: 'Go early. The view runs over the hills into Tamil Nadu.' },
];

export function TripWalk() {
  const [walk, setWalk] = useState({ at: 1, moving: false, back: false });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  function go(at: number) {
    if (at === walk.at) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    clearTimeout(timer.current);
    setWalk({ at, moving: !still, back: at < walk.at });
    if (!still) timer.current = setTimeout(() => setWalk(current => ({ ...current, moving: false })), 1200);
  }
  const current = stops[walk.at];
  return <>
    <div>
      <div className={styles.walkway} aria-hidden="true">
        <div className={styles.walker} style={{ left: `${walk.at * 100 / 3}%`, transform: walk.moving && !walk.back ? 'scaleX(-1)' : undefined }}>
          <div className={walk.moving ? styles.buddyWalk : styles.buddyRest} />
        </div>
      </div>
      <div className={styles.route}>
        {stops.map((stop, index) => <button key={stop.name} type="button" aria-pressed={index === walk.at} onClick={() => go(index)}><span>{index + 1}</span>{stop.name}</button>)}
      </div>
    </div>
    <div className={styles.stopPhoto}>
      <Image src="/images/munnar.jpg" alt="Tea fields covering the hills around Munnar" fill sizes="(max-width: 1160px) 100vw, 1112px" />
      <div className={styles.stopCard} aria-live="polite"><p>{current.day}</p><h3>{current.name}</h3><p>{current.text}</p></div>
    </div>
  </>;
}
