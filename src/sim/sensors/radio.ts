import type { Environment } from '../environment';
import { EARTH_RADIUS, type LatLon, REFRACTION, horizon, lineOfSight } from '../geo';
import { clamp } from '../measure';
import { type Budget, dbSum } from './detect';

const LIGHT = 299792458;
const db = (x: number) => 10 * Math.log10(x);
/** A target must stand this far above the clutter left over in its cell. */
const CLUTTER_THRESHOLD = 13;

/**
 * Extra one-way loss, beyond free space, from the sea and the curve of the Earth. Low down, the
 * reflection off the sea cancels part of the signal; near the horizon the Earth starts to block it;
 * beyond, only a little leaks round, fading by 1-2 dB for every further kilometre.
 */
export function curveLoss(h1: number, h2: number, range: number, hz: number): number {
  const edge = lineOfSight(h1, h2, REFRACTION.radar), x = (2 * Math.PI * h1 * h2 * hz) / (LIGHT * Math.max(range, 1));
  const mirror = x < Math.PI / 6 ? -20 * Math.log10(2 * Math.sin(Math.max(x, 1e-4))) : 0;
  if (range > edge) return Math.max(mirror, 20) + (0.93 * (hz / 1e9) ** (1 / 3) * (range - edge)) / 1000;
  return Math.max(mirror, 20 * Math.max(0, (range / edge - 0.7) / 0.3) ** 2);
}

/** One-way loss through rain, dB. Matters at X-band, hardly at S-band. */
export function rainLoss(env: Environment, a: LatLon, b: LatLon, range: number, hz: number): number {
  const near = env.rainCells().some((c) => {
    const r = c.radiusNm / 60, w = r / c.squeeze;
    return c.lat > Math.min(a.lat, b.lat) - r && c.lat < Math.max(a.lat, b.lat) + r && c.lon > Math.min(a.lon, b.lon) - w && c.lon < Math.max(a.lon, b.lon) + w;
  });
  if (!near) return 0;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const t = (i + 0.5) / 12;
    sum += env.rain({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t }) ** 1.2;
  }
  return 0.0125 * (hz / 1e10) ** 2.9 * (sum / 12) * (range / 1000);
}

/** Radar echo of the sea in dB per square metre: the Naval Research Laboratory's 2012 fit, horizontal polarisation. */
export function seaReflectivity(seaState: number, grazing: number, hz: number): number {
  const a = clamp(grazing, 0.1, 60);
  return -73 + 20.78 * Math.log10(Math.sin((a * Math.PI) / 180)) + ((27.5 + 7.351 * a) * Math.log10(hz / 1e9)) / (1 + 0.95 * a)
    + 25.65 * (1 + seaState) ** (1 / (2 + 0.085 * a + 0.033 * seaState)) + 0.0054 * a * a;
}

export interface RadarFigures {
  hz: number;
  /** Range in metres at which a 1 m² target in the clear has an even chance of detection on one look. */
  referenceRange: number;
  /** Degrees. */
  beam: number;
  /** Length of one range cell, metres. */
  cell: number;
  /** How far echoes from things standing still are pushed down for moving targets, dB. */
  clutterRejection: number;
}

/** Radar: echo out and back against receiver noise plus whatever sea and rain clutter is left. */
export function radarBudget(env: Environment, r: RadarFigures, from: LatLon, h1: number, to: LatLon, h2: number,
  range: number, crossSection: number, closing: number): Budget {
  const wet = 2 * rainLoss(env, from, to, range, r.hz), beam = (r.beam * Math.PI) / 180;
  // Doppler filtering works only on targets moving toward or away: a target crossing at right angles hides in the clutter.
  const filter = r.clutterRejection * clamp(Math.abs(closing) / 40, 0, 1);
  let clutter = -Infinity;
  if (range < horizon(h1, REFRACTION.radar)) {
    const grazing = ((h1 / range - range / (2 * REFRACTION.radar * EARTH_RADIUS)) * 180) / Math.PI;
    const outOfBeam = h2 / range > beam ? 30 : 0; // the beam is on a high target, not the sea below it
    clutter = seaReflectivity(env.seaState, grazing, r.hz) + db(range * beam * r.cell) - outOfBeam;
  }
  const rate = env.rain(to);
  if (rate > 0) { // Rayleigh scattering from raindrops, Z = 200 R^1.6
    const volume = (range * beam) ** 2 * r.cell, wave = LIGHT / r.hz;
    clutter = dbSum(clutter, db(((285 * 200 * rate ** 1.6 * 1e-18) / wave ** 4) * volume));
  }
  const loss = 40 * Math.log10(range / 1000) + 2 * curveLoss(h1, h2, range, r.hz) + wet, quality = 40 * Math.log10(r.referenceRange / 1000);
  const receiver = 40 * Math.log10(range / r.referenceRange); // receiver noise, as an equivalent echo at this range
  return { signal: crossSection, loss, quality, noise: dbSum(receiver, clutter - filter - wet + CLUTTER_THRESHOLD) - receiver };
}

/** Radar intercept: one way, so it reaches much further than the radar does. Power and sensitivity in dBm. */
export function interceptBudget(env: Environment, from: LatLon, h1: number, to: LatLon, h2: number, range: number,
  hz: number, power: number, sensitivity: number): Budget {
  const free = 20 * Math.log10((4 * Math.PI * range * hz) / LIGHT);
  return { signal: power, loss: free + curveLoss(h1, h2, range, hz) + rainLoss(env, from, to, range, hz), noise: 0, quality: -sensitivity };
}

/** True where hills stand in the way. Checked only for targets that would otherwise be seen. */
export function hillsBetween(env: Environment, a: LatLon, h1: number, b: LatLon, h2: number, range: number): boolean {
  const top = env.terrain.highest, n = Math.ceil(range / 1500), k = 2 * REFRACTION.radar * EARTH_RADIUS;
  for (let i = 1; i < n; i++) {
    const t = i / n, d = t * range, ray = h1 + (h2 - h1) * t - (d * (range - d)) / k;
    if (ray >= top) continue;
    const ground = env.terrain.elevation({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t }) ?? 0;
    if (ground > 0 && ground > ray) return true;
  }
  return false;
}
