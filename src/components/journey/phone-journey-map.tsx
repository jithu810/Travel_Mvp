'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GeoJSONSource, LngLatBounds, Map, Marker } from 'mapbox-gl';
import { getMapboxToken } from '@/lib/env';
import { stopWalker } from '@/components/map/walking-buddy';
import { buildMapData, hasCoordinates, orderedStops } from '@/lib/journey/map-data';
import type { JourneyStop } from '@/lib/journey/types';
import styles from './phone-journey.module.css';

const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const padding = { top: 76, bottom: 34, left: 40, right: 40 };
type Mapbox = typeof import('mapbox-gl').default;
type Pin = { id: string; marker: Marker; button: HTMLButtonElement };

function highlight({ marker, button }: Pin, chosen: boolean) {
  button.setAttribute('aria-pressed', String(chosen));
  button.classList.toggle(styles.chosen, chosen);
  marker.getElement().style.zIndex = chosen ? '2' : '1';
}
const areaOf = (gl: Mapbox, markers: ReturnType<typeof buildMapData>['markers']) => markers.reduce((area, stop) => area.extend([stop.longitude, stop.latitude]), new gl.LngLatBounds());
const placesOf = (markers: ReturnType<typeof buildMapData>['markers']) => JSON.stringify(markers.map(stop => [stop.longitude, stop.latitude]).sort());

/** The app's satellite journey map: numbered stops, a dashed planned line, and the camera following the chosen card. */
export function PhoneJourneyMap({ stops, selectedId, onSelect, fitVersion, buddy = false }: { stops: JourneyStop[]; selectedId: string | null; onSelect: (id: string) => void; fitVersion: number; buddy?: boolean }) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<Map | null>(null);
  const library = useRef<Mapbox | null>(null);
  const bounds = useRef<LngLatBounds | null>(null);
  const pins = useRef<Pin[]>([]);
  const walker = useRef<ReturnType<typeof stopWalker> | null>(null);
  const select = useRef(onSelect);
  const chosen = useRef(selectedId), places = useRef('');
  const shown = useRef(selectedId), fitted = useRef(fitVersion);
  const token = getMapboxToken();
  const data = useMemo(() => buildMapData(stops), [stops]);
  const latest = useRef(data);
  // Once shown, the map stays (hidden) when no stop has a place on it: a new one is a new billed load.
  const [hasStops, setHasStops] = useState(data.markers.length > 0);
  if (!hasStops && data.markers.length > 0) setHasStops(true);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => { select.current = onSelect; chosen.current = selectedId; latest.current = data; });

  const drawPins = useCallback(() => {
    const gl = library.current, instance = map.current;
    if (!gl || !instance) return;
    pins.current.forEach(pin => pin.marker.remove());
    pins.current = latest.current.markers.map(stop => {
      const button = document.createElement('button'), face = document.createElement('span');
      button.type = 'button'; button.className = styles.pin; button.dataset.testid = 'phone-stop-pin';
      face.textContent = String(stop.number); button.append(face);
      button.addEventListener('click', () => select.current(stop.id));
      const marker = new gl.Marker({ element: button }).setLngLat([stop.longitude, stop.latitude]).addTo(instance);
      button.setAttribute('role', 'button');
      button.setAttribute('aria-label', `Stop ${stop.number}: ${stop.name}`);
      const pin = { id: stop.id, marker, button };
      highlight(pin, stop.id === chosen.current);
      return pin;
    });
  }, []);

  // One map for the life of the component: a new one is a new billed Mapbox load.
  useEffect(() => {
    if (!token || !container.current || !hasStops) return;
    let disposed = false, instance: Map | undefined, observer: ResizeObserver | undefined;
    const timeout = setTimeout(() => { if (!disposed) setState('error'); }, 20000);
    void import('mapbox-gl').then(({ default: gl }) => {
      if (disposed || !container.current) return;
      if (!gl.supported()) throw new Error('WebGL unavailable');
      const area = areaOf(gl, latest.current.markers);
      bounds.current = area;
      places.current = placesOf(latest.current.markers);
      instance = new gl.Map({ container: container.current, accessToken: token, style: 'mapbox://styles/mapbox/satellite-streets-v12', bounds: area, fitBoundsOptions: { padding, maxZoom: 13 }, maxZoom: 16, pitchWithRotate: false, touchPitch: false, attributionControl: false, logoPosition: 'bottom-left' });
      library.current = gl;
      map.current = instance;
      instance.addControl(new gl.AttributionControl({ compact: true }), 'bottom-right');
      drawPins();
      // Ready as soon as the style is in; tiles keep filling in behind the pins and line.
      instance.once('style.load', () => {
        clearTimeout(timeout);
        if (disposed || !instance) return;
        instance.addSource('planned-line', { type: 'geojson', data: latest.current.line });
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
  }, [token, hasStops, drawPins]);

  // Edits move the pins and line on the existing map; the camera refits only when a point changed.
  useEffect(() => {
    const gl = library.current, instance = map.current;
    if (!gl || !instance) return;
    drawPins();
    (instance.getSource('planned-line') as GeoJSONSource | undefined)?.setData(data.line);
    const next = placesOf(data.markers);
    if (next === places.current || !data.markers.length) return;
    places.current = next;
    bounds.current = areaOf(gl, data.markers);
    instance.fitBounds(bounds.current, { padding, maxZoom: 13, duration: 0 });
    // Journey page: another choice of stops is shown whole. The editor goes on to the stop being edited.
    if (buddy) shown.current = chosen.current;
  }, [data, drawPins, buddy]);

  useEffect(() => {
    for (const pin of pins.current) highlight(pin, pin.id === selectedId);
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

  // Buddy stands at the chosen stop. Another choice sends him walking while that stop's photo grows.
  useEffect(() => {
    const gl = library.current, instance = map.current;
    if (!buddy || state !== 'ready' || !gl || !instance) return;
    const current = stopWalker(gl, instance, orderedStops(stops).map(stop => ({ id: stop.id, photo: stop.photo, coordinates: hasCoordinates(stop) ? [stop.longitude, stop.latitude] : null })), still);
    current.select(chosen.current);
    walker.current = current;
    return () => { current.remove(); walker.current = null; };
  }, [buddy, state, stops]);
  useEffect(() => { walker.current?.select(selectedId); }, [selectedId]);

  const empty = !data.markers.length, failed = !token || state === 'error';
  return <section aria-label="Journey map" className={styles.canvas}>
    <div ref={container} data-testid="phone-journey-map" data-state={empty ? 'empty' : token ? state : 'unconfigured'} className={`h-full w-full ${failed || empty ? 'invisible' : ''}`} />
    {(empty || failed || state !== 'ready') && <p role="status" className={styles.mapNote}>{empty ? 'No map coordinates have been added to this journey yet.' : failed ? 'The map couldn’t load. You can still browse the journey’s stops.' : 'Loading map…'}</p>}
  </section>;
}
