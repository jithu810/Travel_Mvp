import type { Map } from 'mapbox-gl';
import { growTime, stopRoute, walkPosition, type Point, type Step } from '@/lib/discovery/globe-walk';
import styles from './walking-buddy.module.css';

type Mapbox = typeof import('mapbox-gl').default;
const photoSize = 76;

/** Buddy's picture. Loads both poses first, so he never blinks between walking and resting. */
export function buddySprite(size: number, testId: string) {
  for (const name of ['walk', 'idle']) new Image().src = `/images/app/buddy-${name}.webp`;
  const element = document.createElement('div'), sprite = document.createElement('div');
  element.className = styles.buddy; element.dataset.testid = testId; element.setAttribute('aria-hidden', 'true'); element.append(sprite);
  element.style.width = element.style.height = `${size}px`;
  const rest = () => { sprite.className = styles.resting; element.dataset.pose = 'resting'; };
  rest();
  return {
    element, rest,
    // Buddy faces left in his pictures.
    walk(right: boolean) { sprite.className = styles.walking; sprite.style.transform = right ? 'scaleX(-1)' : ''; element.dataset.pose = 'walking'; },
  };
}

/** Grows a stop's photo from pin size and back within `duration`. Returns a function that removes it. */
export function growPhoto(gl: Mapbox, map: Map, { url, at, duration, pinSize }: { url: string; at: Point; duration: number; pinSize: number }) {
  let removed = false, remove = () => {};
  const started = performance.now(), image = new Image();
  image.onload = () => {
    // A slow photo is held for a shorter time; one that is too late for this walk is skipped.
    const time = duration - (performance.now() - started);
    if (removed || time < growTime * 2) return;
    const element = document.createElement('div'), circle = document.createElement('div');
    element.className = styles.photo; element.dataset.testid = 'growing-photo'; element.setAttribute('aria-hidden', 'true'); element.append(circle);
    circle.style.backgroundImage = `url(${JSON.stringify(url)})`;
    const marker = new gl.Marker({ element }).setLngLat(at).addTo(map);
    remove = () => marker.remove();
    const pin = `scale(${pinSize / photoSize})`, edge = growTime / time;
    circle.animate([{ transform: pin, easing: 'cubic-bezier(.33,1,.68,1)' }, { transform: 'none', offset: edge }, { transform: 'none', offset: 1 - edge, easing: 'cubic-bezier(.32,0,.67,0)' }, { transform: pin }], { duration: time, fill: 'forwards' });
  };
  image.src = url;
  return () => { removed = true; remove(); };
}

// The mobile app's timing (travel-mvp-mobile/src/lib/journey/story-buddy-playback.ts).
const stepTime = 1800, returnTime = 1600, stepPause = 250;

/** Buddy on the journey page: he stands at the chosen stop and walks when another one is chosen. */
export function stopWalker(gl: Mapbox, map: Map, stops: { id: string; coordinates: Point | null; photo: string | null }[], still: () => boolean) {
  const places = stops.map(stop => stop.coordinates), buddy = buddySprite(36, 'journey-buddy');
  // Raised a little, so the number of the stop he stands on stays readable.
  const marker = new gl.Marker({ element: buddy.element, anchor: 'bottom', offset: [0, -12] });
  let at: Point | null = null, reached = -1, direction = 0, frame = 0, timer: ReturnType<typeof setTimeout> | undefined, removePhoto = () => {};
  function halt() { cancelAnimationFrame(frame); clearTimeout(timer); removePhoto(); removePhoto = () => {}; buddy.rest(); }
  function stand(index: number) {
    at = places[index] ?? null; reached = index; direction = 0;
    if (at) marker.setLngLat(at).addTo(map); else marker.remove();
  }
  function walk([step, ...rest]: Step[], back: boolean) {
    const { leg, index } = step, started = performance.now(), duration = back ? returnTime : stepTime, photo = stops[index].photo;
    buddy.walk(leg.right);
    if (photo) removePhoto = growPhoto(gl, map, { url: photo, at: places[index]!, duration, pinSize: 32 });
    const move = () => {
      const progress = (performance.now() - started) / duration;
      at = walkPosition(leg, progress); marker.setLngLat(at);
      if (progress < 1) { frame = requestAnimationFrame(move); return; }
      halt(); reached = index;
      if (rest.length) timer = setTimeout(() => walk(rest, back), stepPause); else direction = 0;
    };
    move();
  }
  return {
    select(id: string | null) {
      const target = stops.findIndex(stop => stop.id === id);
      halt();
      const route = still() ? null : stopRoute(places, { at, reached, direction }, target);
      if (!route?.length) { stand(target); return; }
      const back = direction === 0 && target === 0 && reached === places.length - 1 && places.length > 2;
      direction = Math.sign(target - reached) || -direction;
      walk(route, back);
    },
    remove() { halt(); marker.remove(); },
  };
}
