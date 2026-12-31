/** Geometry on the globe. Positions are degrees, distances metres, bearings degrees true (0-360). */
export interface LatLon { lat: number; lon: number }

/** Mean Earth radius. A sphere is within 0.5% of the true ellipsoid everywhere. */
export const EARTH_RADIUS = 6371008.8;
const RAD = Math.PI / 180;

export const wrap360 = (d: number): number => ((d % 360) + 360) % 360;
export const wrap180 = (d: number): number => { const w = wrap360(d); return w > 180 ? w - 360 : w; };
/** Signed turn from one bearing to another, -180 to 180, positive to the right. */
export const turnBetween = (from: number, to: number): number => wrap180(to - from);

/** Great-circle distance. */
export function distance(a: LatLon, b: LatLon): number {
  const p1 = a.lat * RAD, p2 = b.lat * RAD;
  const s1 = Math.sin((p2 - p1) / 2), s2 = Math.sin(((b.lon - a.lon) * RAD) / 2);
  const h = s1 * s1 + Math.cos(p1) * Math.cos(p2) * s2 * s2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial great-circle bearing from a to b. */
export function bearing(a: LatLon, b: LatLon): number {
  const p1 = a.lat * RAD, p2 = b.lat * RAD, dl = (b.lon - a.lon) * RAD;
  return wrap360(Math.atan2(
    Math.sin(dl) * Math.cos(p2),
    Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) / RAD);
}

/** The point reached by going a distance along a great circle that starts on this bearing. */
export function destination(from: LatLon, brg: number, dist: number): LatLon {
  const d = dist / EARTH_RADIUS, t = brg * RAD, p1 = from.lat * RAD;
  const sinP2 = Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(t);
  const p2 = Math.asin(Math.min(1, Math.max(-1, sinP2)));
  const dl = Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * sinP2);
  return { lat: p2 / RAD, lon: wrap180(from.lon + dl / RAD) };
}

/** Points along the great circle from a to b, both ends included, no more than `spacing` metres apart. */
export function greatCirclePath(a: LatLon, b: LatLon, spacing: number): LatLon[] {
  const total = distance(a, b), n = Math.max(1, Math.ceil(total / spacing));
  const out: LatLon[] = [a];
  let p = a;
  for (let i = 1; i < n; i++) out.push(p = destination(p, bearing(p, b), total / n));
  out.push(b);
  return out;
}

/** How much wider than the real Earth the path bends around: straight line, light, and radar in a standard atmosphere. */
export const REFRACTION = { none: 1, visual: 7 / 6, radar: 4 / 3 } as const;

/** Distance to the horizon from a height in metres. */
export const horizon = (height: number, refraction: number): number =>
  Math.sqrt(2 * refraction * EARTH_RADIUS * Math.max(0, height));

/** Farthest distance at which two heights can see each other over a smooth Earth. */
export const lineOfSight = (h1: number, h2: number, refraction: number): number =>
  horizon(h1, refraction) + horizon(h2, refraction);
