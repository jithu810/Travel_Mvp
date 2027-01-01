'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Image from 'next/image';
import type { Map } from 'mapbox-gl';
import { getMapboxToken } from '@/lib/env';
import { guideLine, partyFrame, partySheet, type CreateGuide } from '@/lib/journey/create-guide';
import styles from './phone-create.module.css';

const world = { center: [60, 18] as [number, number], zoom: 0.6 };
// The app's globe size on screen, and the room Buddy and his speech bubble need above it.
const globeRadius = 94, speechHeight = 32, speechGap = 4, sceneMargin = 8;
const centreBelowInset = sceneMargin + speechHeight + speechGap + partySheet.feet * globeRadius / partySheet.radius + globeRadius;
const restAfter = 60000;
// A standing group moves for this many frames, then rests.
const standingFrames = 20;

const motionQuery = '(prefers-reduced-motion: reduce)';
function watchMotion(change: () => void) { const query = window.matchMedia(motionQuery); query.addEventListener('change', change); return () => query.removeEventListener('change', change); }
function watchVisibility(change: () => void) { document.addEventListener('visibilitychange', change); return () => document.removeEventListener('visibilitychange', change); }

/** The globe's radius on screen: how far below its centre the projected surface reaches. */
function screenRadius(map: Map) {
  const { lng, lat } = map.getCenter(), middle = map.project([lng, lat]).y;
  let lowest = middle;
  for (let angle = 30; angle < 90; angle++) lowest = Math.max(lowest, map.project([lng, lat - angle]).y);
  return lowest - middle;
}

/** The satellite globe of the phone Create screen, with Buddy's group walking on top while it turns. */
export function PhoneCreateGlobe({ traveler, days, saving }: CreateGuide) {
  const section = useRef<HTMLElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<Map | null>(null);
  const token = getMapboxToken();
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [globe, setGlobe] = useState<{ centre: number; radius: number } | null>(null);
  const still = useSyncExternalStore(watchMotion, () => window.matchMedia(motionQuery).matches, () => true);
  const hidden = useSyncExternalStore(watchVisibility, () => document.hidden, () => false);
  const [turning, setTurning] = useState(false);
  const [picture, setPicture] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [frame, setFrame] = useState(0);
  const restAt = useRef(0);
  const request = `${traveler}:${days}:${saving}`;

  useEffect(() => {
    if (!token || !container.current) return;
    let disposed = false, instance: Map | undefined, observer: ResizeObserver | undefined;
    const timeout = setTimeout(() => { if (!disposed) setState('error'); }, 20000);
    void import('mapbox-gl').then(({ default: gl }) => {
      if (disposed || !container.current) return;
      if (!gl.supported()) throw new Error('WebGL unavailable');
      instance = new gl.Map({ container: container.current, accessToken: token, style: 'mapbox://styles/mapbox/satellite-streets-v12', projection: 'globe', ...world, interactive: false, attributionControl: false, logoPosition: 'bottom-left' });
      map.current = instance;
      instance.addControl(new gl.AttributionControl({ compact: true }), 'bottom-right');
      instance.on('style.load', () => instance?.setFog({ color: '#669cc4', 'high-color': '#17364f', 'space-color': '#080f1e', 'horizon-blend': 0.015, 'star-intensity': 0.18 }));
      // Places the globe under Buddy's feet and zooms it to the wanted size.
      const fit = () => {
        const height = container.current?.clientHeight;
        if (!instance || !height || !section.current) return;
        const inset = parseFloat(getComputedStyle(section.current).paddingTop) || 0;
        instance.setPadding({ top: Math.max(0, Math.min(2 * (inset + centreBelowInset) - height, height - 40)), bottom: 0, left: 0, right: 0 });
        for (let pass = 0; pass < 3; pass++) {
          const radius = screenRadius(instance);
          if (!(radius > 0)) return;
          instance.setZoom(instance.getZoom() + Math.log2(globeRadius / radius));
        }
        setGlobe({ centre: instance.project(instance.getCenter()).y, radius: screenRadius(instance) });
      };
      instance.on('load', () => {
        clearTimeout(timeout);
        if (disposed) return;
        fit();
        instance?.on('resize', fit);
        setState('ready');
      });
      // Tile errors can be transient; only a map that never loads is replaced by the message.
      instance.on('error', () => {});
      observer = new ResizeObserver(() => instance?.resize());
      observer.observe(container.current);
    }).catch(() => { clearTimeout(timeout); if (!disposed) setState('error'); });
    return () => { disposed = true; clearTimeout(timeout); observer?.disconnect(); instance?.remove(); map.current = null; };
  }, [token]);

  // Every choice keeps the globe turning for another round.
  useEffect(() => { restAt.current = Date.now() + restAfter; }, [request]);
  useEffect(() => {
    const instance = map.current;
    if (state !== 'ready' || !instance || still || hidden) return;
    let timer: ReturnType<typeof setTimeout>;
    const turn = () => {
      const rest = Date.now() >= restAt.current;
      setTurning(!rest);
      if (rest) return;
      const { lng, lat } = instance.getCenter();
      instance.easeTo({ center: [lng - 1, lat], duration: 1000, easing: value => value });
      timer = setTimeout(turn, 1000);
    };
    timer = setTimeout(turn, 0);
    return () => { clearTimeout(timer); if (map.current === instance) instance.stop(); };
  }, [request, state, still, hidden]);

  const walking = turning && !still && !hidden;
  const { row, fps } = partyFrame({ traveler, days, saving }, walking);
  useEffect(() => {
    if (still || hidden || picture !== 'ready') return;
    let left = walking ? Infinity : standingFrames;
    const timer = setInterval(() => {
      if (--left <= 0) { clearInterval(timer); setFrame(0); }
      else setFrame(value => (value + 1) % partySheet.frames);
    }, 1000 / fps);
    return () => clearInterval(timer);
  }, [still, hidden, picture, walking, fps, row]);

  const failed = !token || state === 'error';
  const scale = globe ? globe.radius / partySheet.radius : 0;
  const width = partySheet.cellWidth * scale, height = partySheet.cellHeight * scale;
  return <section ref={section} aria-label="Globe" className={styles.hero}>
    <div className={styles.map}><div ref={container} data-testid="phone-create-globe" data-state={token ? state : 'unconfigured'} data-turning={walking} className="h-full w-full" /></div>
    {(failed || state !== 'ready') && <p role="status" className={styles.mapStatus}>{failed ? 'The map couldn’t load. You can still create your journey.' : 'Exploring the world…'}</p>}
    {!failed && state === 'ready' && globe && picture !== 'failed' && <div data-testid="create-guide" className={styles.scene} style={{ top: globe.centre - globe.radius - partySheet.feet * scale - speechGap - speechHeight, visibility: picture === 'ready' ? undefined : 'hidden' }}>
      <p className={styles.speech}>{guideLine({ traveler, days, saving })}</p>
      <div aria-hidden="true" data-testid="create-party" data-row={row} className={styles.party} style={{ width, height }}>
        <Image src="/images/app/buddy-party.webp" alt="" unoptimized loading="eager" width={partySheet.width} height={partySheet.height} onLoad={() => setPicture('ready')} onError={() => setPicture('failed')}
          style={{ width: partySheet.width * scale, height: partySheet.height * scale, transform: `translate(${-(still ? 0 : frame) * width}px, ${-row * height}px)` }} />
      </div>
    </div>}
  </section>;
}
