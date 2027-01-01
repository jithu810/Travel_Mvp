'use client';

import Image from 'next/image';
import { useState } from 'react';
import type { JourneyStop } from '@/lib/journey/types';
import styles from './phone-journey.module.css';

/** A stop's own photo, or its number. Never a stand-in photo of somewhere else. */
export function StopArt({ stop, number, hidden = false }: { stop: JourneyStop; number: number; hidden?: boolean }) {
  const [failed, setFailed] = useState(false);
  return <span className={styles.art}>{stop.photo && !failed
    ? <Image src={stop.photo} alt={hidden ? '' : `${stop.name} photo`} fill sizes="100vw" draggable={false} unoptimized={stop.photo.startsWith('https:')} onError={() => setFailed(true)} className="object-cover" />
    : <span aria-hidden="true" className={styles.number}>{number}</span>}</span>;
}
