'use client';

import { useEffect, useRef, useState } from 'react';
import type { GeoJSONSource, Map, Marker } from 'mapbox-gl';
import { getMapboxToken } from '@/lib/env';
import type { PhoneJourney } from '@/lib/discovery/phone-home';
import { growTime, legPause, legTime, walkLegs, walkPosition } from '@/lib/discovery/globe-walk';
import styles from './phone-home.module.css';

const world = { center: [78, 18] as [number, number], zoom: 0.8 };
const mercatorY = (latitude: number) => 0.5 - Math.log(Math.tan(Math.PI / 4 + Math.max(-85, Math.min(85, latitude)) * Math.PI / 360)) / (2 * Math.PI);
const latitudeAt = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
type Photos = { journeyId: string; urls: Record<string, string> };
const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The app's satellite globe. Shows the chosen journey's stops, or the slowly turning world. */
export function PhoneGlobe({ journey, bottom, worldVersion, onOpen }: { journey: PhoneJourney | null; bottom: number; worldVersion: number; onOpen: (id: string) => void }) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<Map | null>(null);
  const open = useRef(onOpen);
  const token = getMapboxToken();
  const [photos, setPhotos] = useState<Photos | null>(null);
  const latestPhotos = useRef<Photos | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => { open.current = onOpen; latestPhotos.current = photos; });

  useEffect(() => {
    if (!token || !container.current) return;
    let disposed = false, instance: Map | undefined, observer: ResizeObserver | undefined;
    const timeout = setTimeout(() => { if (!disposed) setState('error'); }, 20000);
    void import('mapbox-gl').then(({ default: gl }) => {
      if (disposed || !container.current) return;
      if (!gl.supported()) throw new Error('WebGL unavailable');
      instance = new gl.Map({ container: container.current, accessToken: token, style: 'mapbox://styles/mapbox/satellite-streets-v12', projection: 'globe', ...world, maxZoom: 16, pitchWithRotate: false, touchPitch: false, attributionControl: false, logoPosition: 'top-left' });
      map.current = instance;
      instance.addControl(new gl.AttributionControl({ compact: true }), 'top-left');
      instance.on('style.load', () => instance?.setFog({ color: '#669cc4', 'high-color': '#17364f', 'space-color': '#080f1e', 'horizon-blend': 0.015, 'star-intensity': 0.18 }));
      instance.on('load', () => {
        clearTimeout(timeout);
        if (disposed || !instance) return;
        instance.addSource('stops', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        const line = ['==', ['geometry-type'], 'LineString'] as const, point = ['==', ['geometry-type'], 'Point'] as const;
        instance.addLayer({ id: 'route-halo', type: 'line', source: 'stops', filter: [...line], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 5, 'line-opacity': 0.65 } });
        instance.addLayer({ id: 'route', type: 'line', source: 'stops', filter: [...line], paint: { 'line-color': '#4a9d7c', 'line-width': 2.5, 'line-dasharray': [2, 2] } });
        instance.addLayer({ id: 'pins', type: 'circle', source: 'stops', filter: [...point], paint: { 'circle-radius': 8, 'circle-color': '#101b2e', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
        instance.addLayer({ id: 'names', type: 'symbol', source: 'stops', filter: [...point], layout: { 'text-field': ['get', 'name'], 'text-size': 12, 'text-anchor': 'top', 'text-offset': [0, ['case', ['get', 'photo'], 2, 1]] as never }, paint: { 'text-color': '#101b2e', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
        instance.on('click', 'pins', event => { const feature = event.features?.[0] as { properties?: Record<string, unknown> | null } | undefined, id = feature?.properties?.journeyId; if (typeof id === 'string') open.current(id); });
        setState('ready');
      });
      // Tile errors can be transient; only a map that never loads is replaced by the message.
      instance.on('error', () => {});
      observer = new ResizeObserver(() => instance?.resize());
      observer.observe(container.current);
    }).catch(() => { clearTimeout(timeout); if (!disposed) setState('error'); });
    return () => { disposed = true; clearTimeout(timeout); observer?.disconnect(); instance?.remove(); map.current = null; };
  }, [token]);

  // Stop photos load only for the chosen journey. Without them the plain pins stay.
  useEffect(() => {
    if (state !== 'ready' || !journey?.places.length) return;
    const request = new AbortController();
    fetch(`/api/journeys/${journey.id}/photos`, { signal: request.signal }).then(response => response.ok ? response.json() : null)
      .then(body => { if (body?.photos && !request.signal.aborted) setPhotos({ journeyId: journey.id, urls: body.photos }); }).catch(() => {});
    return () => request.abort();
  }, [journey, state]);

  useEffect(() => {
    const instance = map.current;
    if (state !== 'ready' || !instance) return;
    const places = journey?.places || [];
    const urls = photos && photos.journeyId === journey?.id ? photos.urls : {};
    const images = places.map((place, index) => urls[place.id] || (index === 0 ? journey!.cover : ''));
    (instance.getSource('stops') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: [
      ...places.map((place, index) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: place.coordinates }, properties: { name: place.name, journeyId: journey!.id, photo: !!images[index] } })),
      ...walkLegs(places).map(leg => ({ type: 'Feature' as const, geometry: { type: 'LineString' as const, coordinates: leg.path }, properties: {} })),
    ] });
    if (!journey || !places.length) return;
    const markers: Marker[] = [];
    let disposed = false;
    void import('mapbox-gl').then(({ default: gl }) => {
      if (disposed) return;
      images.forEach((image, index) => {
        if (!image) return;
        const button = document.createElement('button');
        button.type = 'button'; button.className = styles.pin;
        button.style.backgroundImage = `url(${JSON.stringify(image)})`;
        button.addEventListener('click', () => open.current(journey.id));
        markers.push(new gl.Marker({ element: button }).setLngLat(places[index].coordinates).addTo(instance));
        button.setAttribute('role', 'button');
        button.setAttribute('aria-label', `Open ${journey.title} from the globe`);
        // Every pin opens the same journey, so the keyboard and screen readers get only the first.
        if (index) { button.tabIndex = -1; button.setAttribute('aria-hidden', 'true'); }
      });
    });
    return () => { disposed = true; markers.forEach(marker => marker.remove()); };
  }, [journey, photos, state]);

  useEffect(() => {
    const instance = map.current;
    if (state !== 'ready' || !instance) return;
    const top = 64, places = journey?.places || [];
    const height = instance.getContainer().clientHeight, width = instance.getContainer().clientWidth;
    // Everything is centred in the visible band between the search bar and the sheet.
    const padding = { top, bottom: Math.min(bottom, Math.max(0, height - top - 40)), left: 0, right: 0 }, band = height - padding.top - padding.bottom;
    if (places.length) {
      // Own fit instead of fitBounds, which mis-centres when the map already has lasting padding.
      const xs = places.map(place => place.coordinates[0] / 360), ys = places.map(place => mercatorY(place.coordinates[1]));
      const west = Math.min(...xs), east = Math.max(...xs), north = Math.min(...ys), south = Math.max(...ys);
      const zoom = Math.min(12, Math.log2(width * 0.64 / (512 * Math.max(east - west, 1e-9))), Math.log2(band * 0.52 / (512 * Math.max(south - north, 1e-9))));
      instance.flyTo({ center: [(west + east) * 180, latitudeAt((north + south) / 2)], zoom: Math.max(0, zoom), bearing: 0, padding, duration: still() ? 0 : 2400 });
      return () => { instance.stop(); };
    }
    // The world turns slowly until touched, and shrinks a little on short screens.
    const zoom = Math.max(0.2, Math.min(world.zoom, world.zoom + Math.log2(band * 1.1 / 352)));
    let longitude = world.center[0], turns = 0, timer: ReturnType<typeof setTimeout> | undefined;
    const turn = () => {
      if (++turns > 60) return;
      longitude = ((longitude - 1 + 540) % 360) - 180;
      instance.easeTo({ center: [longitude, world.center[1]], zoom, padding, duration: 1000, easing: value => value });
      timer = setTimeout(turn, 1000);
    };
    const stop = () => clearTimeout(timer);
    instance.easeTo({ center: world.center, zoom, bearing: 0, padding, duration: still() ? 0 : 900 });
    if (!still()) timer = setTimeout(turn, 1000);
    instance.on('mousedown', stop); instance.on('touchstart', stop); instance.on('wheel', stop);
    return () => { stop(); instance.off('mousedown', stop); instance.off('touchstart', stop); instance.off('wheel', stop); };
  }, [journey, bottom, state, worldVersion]);

  // Once the globe has arrived, Buddy walks the trip once, as in the app: the photo of the next
  // stop grows while he is on his way and is back at pin size when he gets there.
  useEffect(() => {
    const instance = map.current, legs = walkLegs(journey?.places || []);
    if (state !== 'ready' || !instance || !journey || !legs.length || still()) return;
    let disposed = false, frame = 0, timer: ReturnType<typeof setTimeout> | undefined, buddy: Marker | undefined, photo: Marker | undefined;
    let stopWaiting = () => {};
    // Both pictures are ready before he sets off, so he never blinks between walking and resting.
    for (const name of ['walk', 'idle']) new Image().src = `/images/app/buddy-${name}.webp`;
    void import('mapbox-gl').then(({ default: gl }) => {
      if (disposed) return;
      function grow(index: number) {
        const place = journey!.places[index], loaded = latestPhotos.current, started = performance.now();
        const url = loaded?.journeyId === journey!.id ? loaded.urls[place.id] : '';
        if (!url) return;
        const image = new Image();
        image.onload = () => {
          // A slow photo is held for a shorter time; one that is too late for this walk is skipped.
          const time = legTime - (performance.now() - started);
          if (disposed || time < growTime * 2) return;
          const element = document.createElement('div'), circle = document.createElement('div');
          element.className = styles.photo; element.setAttribute('aria-hidden', 'true'); element.append(circle);
          circle.style.backgroundImage = `url(${JSON.stringify(url)})`;
          photo?.remove();
          photo = new gl.Marker({ element }).setLngLat(place.coordinates).addTo(instance!);
          const pin = 'scale(.553)', edge = growTime / time;
          circle.animate([{ transform: pin, easing: 'cubic-bezier(.33,1,.68,1)' }, { transform: 'none', offset: edge }, { transform: 'none', offset: 1 - edge, easing: 'cubic-bezier(.32,0,.67,0)' }, { transform: pin }], { duration: time, fill: 'forwards' });
        };
        image.src = url;
      }
      const element = document.createElement('div'), sprite = document.createElement('div');
      element.className = styles.buddy; element.dataset.testid = 'globe-buddy'; element.setAttribute('aria-hidden', 'true'); element.append(sprite);
      function walk(index: number) {
        const leg = legs[index], started = performance.now();
        // Buddy faces left in his pictures.
        sprite.className = styles.walking; sprite.style.transform = leg.right ? 'scaleX(-1)' : '';
        grow(leg.to);
        const step = () => {
          const progress = (performance.now() - started) / legTime;
          buddy!.setLngLat(walkPosition(leg, progress));
          if (progress < 1) { frame = requestAnimationFrame(step); return; }
          sprite.className = styles.resting; photo?.remove(); photo = undefined;
          if (index + 1 < legs.length) timer = setTimeout(() => walk(index + 1), legPause);
        };
        step();
      }
      const arrive = () => {
        if (instance.isMoving()) return;
        instance.off('moveend', arrive);
        buddy = new gl.Marker({ element, anchor: 'bottom' }).setLngLat(legs[0].path[0]).addTo(instance);
        walk(0);
      };
      instance.on('moveend', arrive);
      stopWaiting = () => { instance.off('moveend', arrive); };
      arrive();
    });
    return () => { disposed = true; stopWaiting(); cancelAnimationFrame(frame); clearTimeout(timer); buddy?.remove(); photo?.remove(); };
  }, [journey, state]);

  const failed = !token || state === 'error';
  return <section aria-label="Journey globe" className={styles.globe}>
    <div ref={container} data-testid="phone-globe" data-state={token ? state : 'unconfigured'} className="h-full w-full" />
    {(failed || state !== 'ready') && <p role="status" style={{ bottom }} className="absolute inset-x-0 top-16 flex items-center justify-center p-8 text-center text-sm text-muted">{failed ? 'The map couldn’t load. Search and journeys are still available below.' : 'Exploring the world…'}</p>}
  </section>;
}
