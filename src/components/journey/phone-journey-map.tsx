'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { LngLatBounds, Map, Marker } from 'mapbox-gl';
import { getMapboxToken } from '@/lib/env';
import { buildMapData } from '@/lib/journey/map-data';
import type { JourneyStop } from '@/lib/journey/types';
import styles from './phone-journey.module.css';

const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const padding = { top: 76, bottom: 34, left: 40, right: 40 };

/** The app's satellite journey map: numbered stops, a dashed planned line, and the camera following the chosen card. */
export function PhoneJourneyMap({ stops, selectedId, onSelect, fitVersion }: { stops: JourneyStop[]; selectedId: string | null; onSelect: (id: string) => void; fitVersion: number }) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<Map | null>(null);
  const bounds = useRef<LngLatBounds | null>(null);
  const pins = useRef<{ id: string; marker: Marker; button: HTMLButtonElement }[]>([]);
  const select = useRef(onSelect);
  const shown = useRef(selectedId), fitted = useRef(fitVersion);
  const token = getMapboxToken();
  const data = useMemo(() => buildMapData(stops), [stops]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => { select.current = onSelect; });

  useEffect(() => {
    if (!token || !container.current || !data.markers.length) return;
    let disposed = false, instance: Map | undefined, observer: ResizeObserver | undefined;
    const timeout = setTimeout(() => { if (!disposed) setState('error'); }, 20000);
    void import('mapbox-gl').then(({ default: gl }) => {
      if (disposed || !container.current) return;
      if (!gl.supported()) throw new Error('WebGL unavailable');
      const area = new gl.LngLatBounds();
      for (const stop of data.markers) area.extend([stop.longitude, stop.latitude]);
      bounds.current = area;
      instance = new gl.Map({ container: container.current, accessToken: token, style: 'mapbox://styles/mapbox/satellite-streets-v12', bounds: area, fitBoundsOptions: { padding, maxZoom: 13 }, maxZoom: 16, pitchWithRotate: false, touchPitch: false, attributionControl: false, logoPosition: 'bottom-left' });
      map.current = instance;
      instance.addControl(new gl.AttributionControl({ compact: true }), 'bottom-right');
      pins.current = data.markers.map(stop => {
        const button = document.createElement('button'), face = document.createElement('span');
        button.type = 'button'; button.className = styles.pin; button.dataset.testid = 'phone-stop-pin';
        face.textContent = String(stop.number); button.append(face);
        button.addEventListener('click', () => select.current(stop.id));
        const marker = new gl.Marker({ element: button }).setLngLat([stop.longitude, stop.latitude]).addTo(instance!);
        button.setAttribute('role', 'button');
        button.setAttribute('aria-label', `Stop ${stop.number}: ${stop.name}`);
        return { id: stop.id, marker, button };
      });
      // Ready as soon as the style is in; tiles keep filling in behind the pins and line.
      instance.once('style.load', () => {
        clearTimeout(timeout);
        if (disposed || !instance) return;
        instance.addSource('planned-line', { type: 'geojson', data: data.line });
        instance.addLayer({ id: 'planned-line-halo', type: 'line', source: 'planned-line', layout: { 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 6, 'line-opacity': 0.75, 'line-dasharray': [1, 1] } });
        instance.addLayer({ id: 'planned-line', type: 'line', source: 'planned-line', layout: { 'line-join': 'round' }, paint: { 'line-color': '#4a9d7c', 'line-width': 3, 'line-dasharray': [2, 2] } });
        setState('ready');
      });
      // Tile errors can be transient; only a map that never loads is replaced by the message.
      instance.on('error', () => {});
      observer = new ResizeObserver(() => instance?.resize());
      observer.observe(container.current);
    }).catch(() => { clearTimeout(timeout); if (!disposed) setState('error'); });
    return () => { disposed = true; clearTimeout(timeout); observer?.disconnect(); pins.current.forEach(pin => pin.marker.remove()); pins.current = []; instance?.remove(); map.current = null; };
  }, [token, data]);

  useEffect(() => {
    for (const { id, marker, button } of pins.current) {
      const chosen = id === selectedId;
      button.setAttribute('aria-pressed', String(chosen));
      button.classList.toggle(styles.chosen, chosen);
      marker.getElement().style.zIndex = chosen ? '2' : '1';
    }
    const instance = map.current;
    if (state !== 'ready' || !instance) return;
    if (fitted.current !== fitVersion) {
      fitted.current = fitVersion; shown.current = selectedId;
      if (bounds.current) instance.fitBounds(bounds.current, { padding, maxZoom: 13, bearing: 0, duration: still() ? 0 : 450 });
      return;
    }
    if (shown.current === selectedId) return;
    shown.current = selectedId;
    const stop = data.markers.find(marker => marker.id === selectedId);
    if (!stop) return;
    // Zoom in only when a neighbouring pin would cover the chosen one.
    const at = instance.project([stop.longitude, stop.latitude]);
    const near = Math.min(...data.markers.filter(other => other.longitude !== stop.longitude || other.latitude !== stop.latitude).map(other => at.dist(instance.project([other.longitude, other.latitude]))));
    const zoom = instance.getZoom(), closer = Number.isFinite(near) && near < 40 ? Math.max(zoom, Math.min(15, zoom + Math.log2(40 / Math.max(near, 0.01)))) : zoom;
    instance.easeTo({ center: [stop.longitude, stop.latitude], zoom: closer, offset: [0, 20], duration: still() ? 0 : 450 });
  }, [selectedId, state, data, fitVersion]);

  const empty = !data.markers.length, failed = !token || state === 'error';
  return <section aria-label="Journey map" className={styles.canvas}>
    <div ref={container} data-testid="phone-journey-map" data-state={empty ? 'empty' : token ? state : 'unconfigured'} className={`h-full w-full ${failed || empty ? 'invisible' : ''}`} />
    {(empty || failed || state !== 'ready') && <p role="status" className={styles.mapNote}>{empty ? 'No map coordinates have been added to this journey yet.' : failed ? 'The map couldn’t load. You can still browse the journey’s stops.' : 'Loading map…'}</p>}
  </section>;
}
