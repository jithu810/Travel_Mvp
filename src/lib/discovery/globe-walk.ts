type Point = [number, number];
/** One walk between two mapped stops. `to` is the index of the stop Buddy walks to. */
export type Leg = { to: number; path: Point[]; right: boolean };

// The mobile app's timing (travel-mvp-mobile/src/lib/discovery/travel.ts and globe/stop-photo-pop.tsx).
export const legTime = 2800, legPause = 650, growTime = 450;

const radians = Math.PI / 180;
const wrap = (longitude: number) => ((longitude + 180) % 360 + 360) % 360 - 180;

/** Shortest paths over the globe between consecutive stops. Stops at the same place are skipped. */
export function walkLegs(places: { coordinates: Point }[]): Leg[] {
  const vector = ([longitude, latitude]: Point) => [Math.cos(latitude * radians) * Math.cos(longitude * radians), Math.cos(latitude * radians) * Math.sin(longitude * radians), Math.sin(latitude * radians)];
  return places.slice(1).flatMap((place, index) => {
    const start = places[index].coordinates, a = vector(start), b = vector(place.coordinates);
    const cosine = Math.max(-1, Math.min(1, a.reduce((sum, value, i) => sum + value * b[i], 0)));
    const side = b.map((value, i) => value - cosine * a[i]), length = Math.hypot(...side), angle = Math.atan2(length, cosine);
    if (length < 1e-10) return []; // The same place, or exactly opposite sides of the earth.
    const steps = Math.min(96, Math.max(8, Math.ceil(angle / radians / 2)));
    const path: Point[] = [start];
    for (let step = 1; step <= steps; step++) {
      const turn = angle * step / steps, [x, y, z] = a.map((value, i) => value * Math.cos(turn) + side[i] / length * Math.sin(turn));
      const [longitude, latitude] = step === steps ? place.coordinates : [Math.atan2(y, x) / radians, Math.atan2(z, Math.hypot(x, y)) / radians];
      // Longitudes run on past 180 so a path over the date line stays in one piece.
      const last = path[path.length - 1][0];
      path.push([last + wrap(longitude - last), latitude]);
    }
    return [{ to: index + 1, path, right: path[1][0] >= start[0] }];
  });
}

/** The position at `progress` (0 to 1) of a leg. */
export function walkPosition({ path }: Leg, progress: number): Point {
  const at = Math.max(0, Math.min(1, progress)) * (path.length - 1), index = Math.min(Math.floor(at), path.length - 2);
  const [a, b] = [path[index], path[index + 1]], part = at - index;
  return [a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part];
}
