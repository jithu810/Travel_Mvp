"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getMapboxToken } from "@/lib/env";
import { buildMapData } from "@/lib/journey/map-data";
import type { JourneyStop } from "@/lib/journey/types";
import type { LocationFix } from '@/lib/travel/location';
import type { RoadGeometry } from '@/lib/travel/navigation';
import { NAVIGATION_MAP_STYLE, navigationCamera, followNavigationCamera, reliableHeading, type NavigationCameraState } from '@/lib/travel/navigation-camera';
import { freshLocation, MAX_ARRIVAL_ACCURACY_METERS } from '@/lib/travel/location';
import type { TravelStatus } from '@/lib/travel/session';
import type { trackGeometry } from '@/lib/travel/track';

type Props = { stops: JourneyStop[]; selectedId: string | null; onSelect: (id: string) => void; story?: boolean; progress?: { completedIds: string[]; currentId: string | null }; locationEnabled?: boolean; currentLocation?: LocationFix | null; navigationRoute?: RoadGeometry; travelledTrack?: ReturnType<typeof trackGeometry>; navigationMode?: boolean; travelStatus?: TravelStatus };

function stopState(id: string, progress: Props['progress']) {
  return !progress ? null : progress.completedIds.includes(id) ? 'completed' : progress.currentId === id ? 'current' : 'upcoming';
}

function RoutePreview({ stops, selectedId, onSelect, story, progress, navigationMode = false }: Props) {
  const data = buildMapData(stops);
  if (!data.markers.length) return <div className="flex h-80 items-center justify-center p-8 text-center text-sm text-muted">No map coordinates have been added to this journey yet.</div>;
  const lngs = data.markers.map((stop) => stop.longitude);
  const lats = data.markers.map((stop) => stop.latitude);
  const west = Math.min(...lngs), east = Math.max(...lngs), south = Math.min(...lats), north = Math.max(...lats);
  const point = (lng: number, lat: number) => [east === west ? 50 : 10 + ((lng - west) / (east - west)) * 80, north === south ? 50 : 85 - ((lat - south) / (north - south)) * 70];
  return <div className={`relative bg-inset ${navigationMode ? "h-[min(360px,65dvh)] sm:h-[min(500px,65dvh)]" : story ? "h-[360px] sm:h-[500px]" : "h-80 sm:h-96"}`}>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" className="absolute inset-0 h-full w-full">
      {data.line.geometry.coordinates.map((segment, index) => <polyline key={index} points={segment.map(([lng, lat]) => point(lng, lat).join(",")).join(" ")} fill="none" stroke="#4a9d7c" strokeWidth="0.7" strokeDasharray="1.4 1" />)}
    </svg>
    {data.markers.map((stop) => {
      const [left, top] = point(stop.longitude, stop.latitude);
      const status = stopState(stop.id, progress);
      return <button key={stop.id} type="button" data-testid="route-marker" data-sequence={stop.sequence} data-progress={status || undefined} aria-label={`${status ? status + ' stop' : 'Stop'} ${stop.number}: ${stop.name}`} aria-pressed={stop.id === selectedId}
        onClick={() => onSelect(stop.id)} style={{ left: `${left}%`, top: `${top}%` }} className={`journey-map-marker absolute -translate-x-1/2 -translate-y-1/2 text-sm ${status ? 'is-' + status : stop.id === selectedId ? 'is-selected' : ''}`}>{status === 'completed' ? '✓' : stop.number}</button>;
    })}
    <p className="absolute right-3 bottom-3 left-3 text-xs text-muted">Route overview · Geographic map unavailable</p>
  </div>;
}

export function JourneyMap({ stops, selectedId, onSelect, story = false, progress, locationEnabled = false, currentLocation, navigationRoute, travelledTrack, navigationMode = false, travelStatus }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<import("mapbox-gl").Map | null>(null);
  const locationMarker = useRef<import('mapbox-gl').Marker | null>(null);
  const markersRef = useRef<{ id: string; marker: import("mapbox-gl").Marker; button: HTMLButtonElement }[]>([]);
  const selectRef = useRef(onSelect);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [following, setFollowing] = useState(false);
  const followingRef = useRef(false);
  const cameraAnchor = useRef<LocationFix | null>(null);
  const resumeFollow = useRef(false);
  const [cameraState, setCameraState] = useState<NavigationCameraState>('OVERVIEW');
  const token = getMapboxToken();
  const data = useMemo(() => buildMapData(stops), [stops]);
  useEffect(() => { selectRef.current = onSelect; }, [onSelect]);
  useEffect(() => {
    if (!navigationMode) return;
    if (travelStatus === 'PAUSED') resumeFollow.current = followingRef.current;
    else if (travelStatus !== 'ACTIVE') resumeFollow.current = false;
  }, [navigationMode, travelStatus]);
  useEffect(() => {
    if (currentLocation) return;
    const timer = setTimeout(() => { followingRef.current = false; cameraAnchor.current = null; setFollowing(false); }, 0);
    return () => clearTimeout(timer);
  }, [currentLocation]);

  useEffect(() => {
    if (!token || !container.current || !data.markers.length) return;
    let disposed = false;
    let observer: ResizeObserver | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let map: import("mapbox-gl").Map | undefined;
    let failed = false;
    function fail() {
      if (disposed || failed) return;
      failed = true; clearTimeout(timeout); observer?.disconnect();
      markersRef.current.forEach(({ marker }) => marker.remove()); markersRef.current = [];
      locationMarker.current?.remove(); locationMarker.current = null;
      map?.remove(); mapRef.current = null; setState("error");
    }
    async function initialize() {
      try {
        const mapbox = (await import("mapbox-gl")).default;
        if (disposed || !container.current) return;
        if (!mapbox.supported()) throw new Error("WebGL unavailable");
        map = new mapbox.Map({ container: container.current, accessToken: token, style: navigationMode ? NAVIGATION_MAP_STYLE : "mapbox://styles/mapbox/streets-v12", center: [data.markers[0].longitude, data.markers[0].latitude], zoom: 11,
          ...(navigationMode ? { projection: 'mercator', config: { basemap: { show3dObjects: true, show3dBuildings: true, show3dTrees: false, show3dLandmarks: false, lightPreset: 'day' } } } : {}),
          ...(locationEnabled ? { attributionControl: false, performanceMetricsCollection: false } : {}) });
        mapRef.current = map;
        if (locationEnabled) map.on('movestart', event => { if (event.originalEvent) { resumeFollow.current = false; followingRef.current = false; setFollowing(false); setCameraState('USER_INTERACTED'); } });
        if (navigationMode) map.on('moveend', () => {
          if (container.current && map) { container.current.dataset.pitch = String(map.getPitch()); container.current.dataset.zoom = String(map.getZoom()); container.current.dataset.bearing = String(map.getBearing()); }
          if (followingRef.current) setCameraState('FOLLOWING');
        });
        map.addControl(new mapbox.NavigationControl(story ? { showCompass: false } : undefined), "top-right");
        const bounds = new mapbox.LngLatBounds();
        for (const stop of data.markers) {
          const button = document.createElement("button");
          button.type = "button"; button.textContent = String(stop.number);
          button.className = "journey-map-marker";
          button.setAttribute("aria-label", `Stop ${stop.number}: ${stop.name}`);
          button.dataset.testid = "route-marker"; button.dataset.sequence = String(stop.sequence);
          const popupContent = document.createElement("div");
          const heading = document.createElement("strong"); heading.textContent = `${stop.number}. ${stop.name}`;
          const description = document.createElement("p"); description.textContent = stop.description.slice(0, 180);
          popupContent.append(heading, description);
          const marker = new mapbox.Marker({ element: button }).setLngLat([stop.longitude, stop.latitude]).addTo(map);
          // Selecting a stop opens its popup; it must not take focus from the stop editor.
          if (!navigationMode) marker.setPopup(new mapbox.Popup({ offset: 24, focusAfterOpen: false }).setDOMContent(popupContent));
          button.setAttribute("role", "button");
          button.addEventListener("click", () => selectRef.current(stop.id));
          markersRef.current.push({ id: stop.id, marker, button });
          bounds.extend([stop.longitude, stop.latitude]);
        }
        map.fitBounds(bounds, { padding: story ? { top: locationEnabled ? 120 : 70, right: 85, bottom: 55, left: 55 } : 55, maxZoom: 13, duration: 0 });
        map.on("load", () => {
          if (disposed || failed || !map) return;
          clearTimeout(timeout);
          map.addSource("journey-sequence", { type: "geojson", data: data.line });
          if (story) map.addLayer({ id: "journey-sequence-outline", type: "line", source: "journey-sequence", ...(navigationMode ? { slot: 'middle' } : {}), paint: { "line-color": "#ffffff", "line-width": 8, "line-opacity": 0.9 }, layout: { "line-join": "round", "line-cap": "round" } });
          map.addLayer({ id: "journey-sequence", type: "line", source: "journey-sequence", ...(navigationMode ? { slot: 'middle' } : {}), paint: { "line-color": "#4a9d7c", "line-width": locationEnabled ? 3 : 4, "line-opacity": locationEnabled ? 0.55 : 0.85, ...(locationEnabled ? { 'line-dasharray': [2, 2] } : {}) }, layout: { "line-join": "round", "line-cap": "round" } });
          setState("ready");
        });
        map.on("error", event => {
          if ('sourceId' in event && event.sourceId === 'travelled-track') {
            if (container.current) container.current.dataset.track = 'unavailable';
            return;
          }
          fail();
        });
        timeout = setTimeout(fail, 12000);
        observer = new ResizeObserver(() => map?.resize()); observer.observe(container.current);
      } catch { fail(); }
    }
    void initialize();
    return () => { disposed = true; clearTimeout(timeout); observer?.disconnect(); markersRef.current.forEach(({ marker }) => marker.remove()); markersRef.current = []; locationMarker.current?.remove(); locationMarker.current = null; if (!failed) map?.remove(); mapRef.current = null; };
  }, [token, data, story, locationEnabled, navigationMode]);

  useEffect(() => {
    let disposed = false;
    const map = mapRef.current;
    if (!currentLocation || !map || state !== 'ready') { locationMarker.current?.remove(); locationMarker.current = null; followingRef.current = false; return; }
    async function update() {
      const mapbox = (await import('mapbox-gl')).default;
      if (disposed || map !== mapRef.current || !currentLocation) return;
      if (!locationMarker.current) {
        const element = document.createElement('div');
        element.className = 'journey-current-location';
        element.dataset.testid = 'current-location-marker';
        element.setAttribute('role', 'img'); element.setAttribute('aria-label', 'Your current location');
        locationMarker.current = new mapbox.Marker({ element }).setLngLat([currentLocation.longitude, currentLocation.latitude]).addTo(map!);
      }
      locationMarker.current.setLngLat([currentLocation.longitude, currentLocation.latitude]);
      const element = locationMarker.current.getElement();
      const heading = navigationMode ? reliableHeading(currentLocation) : currentLocation.heading;
      element.classList.toggle('has-heading', heading !== null);
      element.setAttribute('aria-label', heading !== null ? 'Your current location and reported heading' : 'Your current location');
      locationMarker.current.setRotationAlignment('map').setRotation(heading ?? 0);
      if (navigationMode && travelStatus === 'ACTIVE' && resumeFollow.current && freshLocation(currentLocation) && currentLocation.accuracy <= MAX_ARRIVAL_ACCURACY_METERS) {
        resumeFollow.current = false; followingRef.current = true; setFollowing(true); setCameraState('RECENTERING');
      }
      if (followingRef.current && map) {
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const camera = navigationMode ? followNavigationCamera(currentLocation, cameraAnchor.current, map.getBearing(), reducedMotion) : { center: [currentLocation.longitude, currentLocation.latitude] as [number, number], ...(heading !== null ? { bearing: heading } : {}), zoom: 14, padding: { top: 100, bottom: 30, left: 30, right: 30 }, duration: reducedMotion ? 0 : 600 };
        if (camera) { cameraAnchor.current = currentLocation; map.easeTo(camera); }
      }
    }
    void update();
    return () => { disposed = true; };
  }, [currentLocation, state, navigationMode, travelStatus]);

  useLayoutEffect(() => {
    const map = mapRef.current;
    if (!map || state !== 'ready') return;
    // Clear obsolete blue geometry before the browser paints a new destination/profile.
    const source = map.getSource('travel-navigation') as import('mapbox-gl').GeoJSONSource | undefined;
    const line: { type: 'Feature'; properties: Record<string, never>; geometry: RoadGeometry } = { type: 'Feature', properties: {}, geometry: navigationRoute || { type: 'LineString', coordinates: [] } };
    if (source) source.setData(line);
    else if (navigationRoute) {
      map.addSource('travel-navigation', { type: 'geojson', data: line });
      map.addLayer({ id: 'travel-navigation-outline', type: 'line', source: 'travel-navigation', ...(navigationMode ? { slot: 'middle' } : {}), paint: { 'line-color': '#ffffff', 'line-width': 9 }, layout: { 'line-join': 'round', 'line-cap': 'round' } });
      map.addLayer({ id: 'travel-navigation', type: 'line', source: 'travel-navigation', ...(navigationMode ? { slot: 'middle' } : {}), paint: { 'line-color': '#2677d9', 'line-width': 6 }, layout: { 'line-join': 'round', 'line-cap': 'round' } });
    }
  }, [navigationRoute, state, navigationMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || state !== 'ready' || !navigationMode || !travelledTrack) return;
    // Historical GPS geometry updates independently of navigation/camera/map lifetime.
    try {
      const line = { type: 'Feature' as const, properties: {}, geometry: travelledTrack };
      const source = map.getSource('travelled-track') as import('mapbox-gl').GeoJSONSource | undefined;
      if (source) source.setData(line);
      else {
        map.addSource('travelled-track', { type: 'geojson', data: line });
        map.addLayer({ id: 'travelled-track', source: 'travelled-track', type: 'line', slot: 'middle', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#9333ea', 'line-width': 5, 'line-opacity': 0.9 } }, map.getLayer('travel-navigation-outline') ? 'travel-navigation-outline' : undefined);
      }
      if (container.current) container.current.dataset.track = travelledTrack.coordinates.length ? 'recorded' : 'empty';
    } catch { /* Track rendering must not interrupt GPS, navigation, or arrival. */ }
  }, [travelledTrack, state, navigationMode]);

  function recenter() {
    if (!currentLocation || (navigationMode && (!freshLocation(currentLocation) || currentLocation.accuracy > MAX_ARRIVAL_ACCURACY_METERS))) return;
    if (navigationMode) { cameraAnchor.current = currentLocation; followingRef.current = true; setFollowing(true); setCameraState('RECENTERING'); }
    mapRef.current?.easeTo(navigationMode ? navigationCamera(currentLocation, window.matchMedia('(prefers-reduced-motion: reduce)').matches) : { center: [currentLocation.longitude, currentLocation.latitude], zoom: 13, duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 400 });
  }

  useEffect(() => {
    markersRef.current.forEach(({ id, marker, button }) => {
      const selected = id === selectedId;
      const status = stopState(id, progress);
      const stop = data.markers.find(stop => stop.id === id);
      for (const name of ['completed', 'current', 'upcoming']) button.classList.toggle('is-' + name, status === name);
      if (stop) {
        button.textContent = status === 'completed' ? '✓' : String(stop.number);
        button.setAttribute('aria-label', `${status ? status + ' stop' : 'Stop'} ${stop.number}: ${stop.name}`);
      }
      if (status) button.dataset.progress = status;
      else delete button.dataset.progress;
      button.setAttribute("aria-pressed", String(selected)); button.classList.toggle("is-selected", selected);
      if (selected && !navigationMode && !marker.getPopup()?.isOpen()) marker.togglePopup();
      else if (!selected && marker.getPopup()?.isOpen()) marker.getPopup()?.remove();
    });
  }, [selectedId, state, progress, data, navigationMode]);

  const selected = data.markers.find((stop) => stop.id === selectedId);
  const fallback = !token || state === "error" || !data.markers.length;
  const canFollow = !!currentLocation && (!navigationMode || (freshLocation(currentLocation) && currentLocation.accuracy <= MAX_ARRIVAL_ACCURACY_METERS));
  const cameraMessage = travelStatus === 'PAUSED' ? 'Navigation paused' : ['COMPLETED', 'CANCELLED'].includes(travelStatus || '') ? 'Navigation stopped' : !currentLocation ? 'Waiting for location' : !canFollow ? 'Waiting for precise GPS' : following ? 'Following your location' : cameraState === 'USER_INTERACTED' ? 'Map moved · tap Center on me' : 'Browse map · Follow when ready';
  return <section aria-label="Journey route map" className={`overflow-hidden rounded-3xl border border-line bg-surface ${story ? '[&_.mapboxgl-popup]:z-[3]' : ''}`}>
    <div className={fallback ? "hidden" : "relative"}><div ref={container} data-testid="journey-map" data-state={state} data-map-style={navigationMode ? 'standard' : 'streets-v12'} data-camera={navigationMode && travelStatus !== 'ACTIVE' ? travelStatus : !currentLocation ? 'WAITING_GPS' : cameraState} data-navigation={navigationRoute ? 'road-route' : 'none'} className={`w-full ${navigationMode ? "h-[min(360px,65dvh)] sm:h-[min(500px,65dvh)]" : story ? "h-[360px] sm:h-[500px]" : "h-80 sm:h-96"}`}/>{state === "loading" && !fallback && <p role="status" className="absolute bottom-4 left-4 rounded-xl bg-surface p-3 text-sm shadow">Loading journey map…</p>}
      {navigationMode && state === 'ready' && <p role="status" data-testid="camera-status" className="pointer-events-none absolute bottom-9 left-3 z-[4] max-w-[calc(100%-1.5rem)] rounded-full bg-surface/95 px-3 py-2 text-xs font-semibold text-accent shadow">{cameraMessage}</p>}
      {locationEnabled && state === 'ready' && <><button type="button" disabled={!canFollow} onClick={recenter} className="absolute top-3 left-3 z-[4] min-h-11 rounded-full border border-line bg-surface px-4 text-sm font-semibold text-accent shadow disabled:opacity-50">Center on me</button><button type="button" disabled={!canFollow} aria-pressed={following && !!currentLocation} onClick={() => { followingRef.current = !followingRef.current; setFollowing(followingRef.current); if (followingRef.current) recenter(); else setCameraState('USER_INTERACTED'); }} className="absolute top-16 left-3 z-[4] min-h-11 rounded-full border border-line bg-surface px-4 text-sm font-semibold text-accent shadow disabled:opacity-50">{following && currentLocation ? 'Stop following' : 'Follow'}</button><p className="absolute right-2 bottom-1 rounded bg-surface/90 px-2 text-[10px] text-muted"><a href="https://www.mapbox.com/about/maps/" target="_blank" rel="noreferrer">© Mapbox</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a></p></>}
    </div>
    {fallback && <RoutePreview stops={stops} selectedId={selectedId} onSelect={onSelect} story={story} progress={progress} navigationMode={navigationMode}/>}
    {story && !navigationMode && <p className="border-t border-line px-5 py-3 text-xs font-semibold text-accent">{stops.length} stops · {data.markers[0]?.name || "Journey overview"}{data.markers.length > 1 ? ` → ${data.markers.at(-1)?.name}` : ""}</p>}
    {selected && !navigationMode && <div role="status" className="border-t border-line px-5 py-4"><p className="font-semibold">{selected.number}. {selected.name}</p>{selected.description && <p className="mt-1 text-sm text-muted">{selected.description}</p>}</div>}
    <p className="border-t border-line px-5 py-3 text-xs leading-5 text-muted">{navigationMode ? 'Green: creator’s planned stops. Blue: live road navigation. Purple: accepted GPS movement; gaps are not invented.' : locationEnabled ? 'Dashed green connects the creator’s stored stops. Blue shows the calculated road route to your next stop.' : 'Lines connect stored stops in their original sequence, not roads or navigation directions.'}{data.missing ? ` ${data.missing} ${data.missing === 1 ? "stop has" : "stops have"} no coordinates; missing legs are not drawn.` : ""}</p>
  </section>;
}
