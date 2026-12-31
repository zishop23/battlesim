import type { LatLon } from '../geo';

const M_PER_DEG = 111195, RAD = Math.PI / 180;
type XY = [number, number];

/**
 * Straight lanes across an area, along its long side. Works on a flat patch around the middle of
 * the area, which is close enough at the size of a patrol box.
 */
function lanes(area: LatLon[], count: (width: number) => number, inset: number): [LatLon, LatLon][] {
  const mid = { lat: area.reduce((s, p) => s + p.lat, 0) / area.length, lon: area.reduce((s, p) => s + p.lon, 0) / area.length };
  const k = Math.cos(mid.lat * RAD) * M_PER_DEG;
  const flat = area.map((p): XY => [(p.lon - mid.lon) * k, (p.lat - mid.lat) * M_PER_DEG]);
  const turned = (deg: number) => { const s = Math.sin(deg * RAD), c = Math.cos(deg * RAD); return flat.map(([x, y]): XY => [x * c - y * s, x * s + y * c]); };
  const span = (v: number[]) => Math.max(...v) - Math.min(...v);
  let best = 0, narrow = Infinity; // turn that puts the narrow way across x
  for (let d = 0; d < 180; d += 3) { const w = span(turned(d).map((p) => p[0])); if (w < narrow - 1) { narrow = w; best = d; } }
  const poly = turned(best), left = Math.min(...poly.map((p) => p[0])), n = Math.max(1, count(narrow)), step = narrow / n;
  const s = Math.sin(-best * RAD), c = Math.cos(-best * RAD);
  const back = ([x, y]: XY): LatLon => { const e = x * c - y * s, m = x * s + y * c; return { lat: mid.lat + m / M_PER_DEG, lon: mid.lon + e / k }; };
  const out: [LatLon, LatLon][] = [];
  for (let i = 0; i < n; i++) {
    const x = left + step * (i + 0.5), ys: number[] = [];
    poly.forEach((p, j) => {
      const q = poly[(j + 1) % poly.length]!;
      if ((p[0] <= x) !== (q[0] <= x)) ys.push(p[1] + ((q[1] - p[1]) * (x - p[0])) / (q[0] - p[0]));
    });
    if (ys.length < 2) continue;
    const lo = Math.min(...ys), hi = Math.max(...ys), cut = Math.min(inset, (hi - lo) / 4);
    out.push([back([x, lo + cut]), back([x, hi - cut])]);
  }
  return out;
}

const gap = (a: LatLon, b: LatLon) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos(a.lat * RAD));
/** Starts a track at whichever of its possible ends is nearest. */
const nearest = (tracks: LatLon[][], from: LatLon): LatLon[] => tracks.reduce((a, b) => (gap(from, b[0]!) < gap(from, a[0]!) ? b : a));

/** Up one side of the area and down the other, to be gone round again and again. */
export function patrolTrack(area: LatLon[], from: LatLon): LatLon[] {
  const [l, r] = lanes(area, () => 2, 0);
  if (!l) return [];
  if (!r) return nearest([[l[0], l[1]], [l[1], l[0]]], from);
  const ring = [l[0], l[1], r[1], r[0]];
  return nearest(ring.map((_, i) => [...ring.slice(i), ...ring.slice(0, i)]), from);
}

/** Up and down in parallel lanes until the whole area has been covered. */
export function searchTrack(area: LatLon[], spacing: number, from: LatLon): LatLon[] {
  const all = lanes(area, (w) => Math.min(60, Math.ceil(w / spacing - 0.05)), spacing / 2);
  const sweep = (list: [LatLon, LatLon][], flip: number) => list.flatMap(([a, b], i) => ((i + flip) % 2 ? [b, a] : [a, b]));
  return all.length ? nearest([all, all.slice().reverse()].flatMap((l) => [sweep(l, 0), sweep(l, 1)]), from) : [];
}
