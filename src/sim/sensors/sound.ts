import type { Environment } from '../environment';
import { type LatLon, distance, greatCirclePath } from '../geo';
import { NM, clamp } from '../measure';
import type { Budget } from './detect';

/*
 * Underwater sound, ported from SUBSIM (World.tl, crossLoss, ambient, echoTS, playerSweep, enemyPing).
 * Levels are on SUBSIM's own decibel scale, which its ranges were tuned on. Depths are metres, positive down.
 */

/** Pitch of the steady machinery tones a narrowband search listens for. */
export const TONE_HZ = 150;
/** Low tones fade far less with distance than broadband noise. */
const TONE_ABSORPTION = 0.25;
/** Signal needed above the background before an operator can call it. */
const PASSIVE_THRESHOLD = 6, ACTIVE_THRESHOLD = 10;
const CZ_HALF_WIDTH = 2 * NM, CZ_MIN_DEPTH = 3600;

export interface Point3 { pos: LatLon; depth: number }
export interface SoundPath { loss: number; path: 'direct' | 'CZ1' | 'CZ2' }

/**
 * Loss for crossing the layer at a given pitch. A layer D metres deep only traps sound above about
 * 1500/(0.008 D^1.5) Hz; lower sound leaks through. Steep sound goes straight through, and thin layers block little.
 */
export function layerCrossing(env: Environment, mid: LatLon, layer: number, hz: number, range: number, depthGap: number): number {
  const cutoff = 1500 / (0.008 * layer ** 1.5), pitch = 0.12 + 0.88 / (1 + (cutoff / hz) ** 2);
  const thick = clamp((layer - 10) / 40, 0.25, 1);
  const angle = (Math.atan2(depthGap, range) * 180) / Math.PI, shallow = 1 - clamp((angle - 2) / 6, 0, 1);
  return env.crossingLoss(mid) * pitch * thick * shallow;
}

/** What two points have in common for every pitch of sound between them. */
interface Between { range: number; gap: number; shallow: number; mid: LatLon; layer: number | null }
function between(env: Environment, a: Point3, b: Point3): Between {
  const gap = Math.abs(a.depth - b.depth), mid = { lat: (a.pos.lat + b.pos.lat) / 2, lon: (a.pos.lon + b.pos.lon) / 2 };
  return {
    range: Math.max(Math.hypot(distance(a.pos, b.pos), gap), 18), gap, mid, layer: env.layer(mid),
    shallow: Math.min(env.waterDepth(a.pos), env.waterDepth(b.pos)),
  };
}

/**
 * One-way transmission loss: spreading and absorption, the surface duct, the layer, and in deep water
 * the convergence zones. `absorption` is 1 for broadband sound.
 */
export function soundPath(env: Environment, a: Point3, b: Point3, hz: number, absorption = 1, g = between(env, a, b)): SoundPath {
  const { range, gap, shallow, layer } = g, km = range / 1000;
  const bottom = shallow < 150 ? 1.35 : shallow < 1000 ? 1.15 : 1; // more bounces in shallow water
  let loss = 20 * Math.log10(range) + bottom * absorption * km;
  // Sound between a shallow and a deep point leaves the surface duct and bends away.
  if (gap > 60 && range > 0.5 * NM) {
    loss += Math.min(6, (gap - 60) / 40) * Math.min(1, (range / NM - 0.5) / 3) * Math.min(1, 0.4 + hz / 1600);
  }
  if (layer) {
    const above = a.depth < layer;
    if (above !== b.depth < layer) loss += layerCrossing(env, g.mid, layer, hz, range, gap);
    else if (above && range > 2 * NM) loss -= 2;
  }
  let path: SoundPath['path'] = 'direct';
  if (shallow > CZ_MIN_DEPTH) {
    for (const n of [1, 2] as const) {
      const width = CZ_HALF_WIDTH * (1 + 0.25 * (n - 1)), off = Math.abs(range - env.convergenceRange * n);
      if (off >= width) continue;
      const zone = 20 * Math.log10(range) + 0.15 * km + 10 + 5 * (n - 1) + 7 * (off / width) ** 2;
      if (zone < loss) { loss = zone; path = n === 1 ? 'CZ1' : 'CZ2'; }
    }
  }
  return { loss, path };
}

/** Islands and shoals stop sound. Checked only for contacts that would otherwise be heard. */
export const landBetween = (env: Environment, a: LatLon, b: LatLon): boolean =>
  greatCirclePath(a, b, 1500).slice(1, -1).some((p) => env.waterDepth(p) < 10);

/** Background noise of the sea: wind and waves, rain, and a little less below the layer. */
export function ambientNoise(env: Environment, at: Point3): number {
  const rain = env.rain(at.pos), layer = env.layer(at.pos);
  return 55 + 3 * env.seaState + (rain > 0 ? clamp(5 + rain * 0.25, 5, 12) : 0) - (layer && at.depth > layer ? 2 : 0);
}

export interface Listener { gain: number; hz: number; noise: number; tonePenalty: number }

/** Passive sonar: broadband and narrowband budgets. The operator uses whichever is clearer. */
export function passiveBudgets(env: Environment, source: Point3, level: number, tones: number, at: Point3, s: Listener) {
  const g = between(env, source, at), wide = soundPath(env, source, at, s.hz, 1, g), narrow = soundPath(env, source, at, TONE_HZ, TONE_ABSORPTION, g);
  const quality = s.gain - PASSIVE_THRESHOLD;
  return {
    broadband: { signal: level, loss: wide.loss, noise: s.noise, quality } as Budget,
    narrowband: { signal: level + tones - s.tonePenalty, loss: narrow.loss, noise: s.noise, quality } as Budget,
  };
}

/** Active sonar: out and back, with the echo strength of the target at this angle. */
export function activeBudget(env: Environment, at: Point3, ping: number, hz: number, target: Point3, echo: number, gain: number, noise: number): Budget {
  const reverberation = Math.min(env.waterDepth(at.pos), env.waterDepth(target.pos)) < 300 ? 8 : 0;
  return { signal: ping + echo, loss: 2 * soundPath(env, at, target, hz).loss, noise: noise + reverberation, quality: gain - ACTIVE_THRESHOLD };
}

/** Echo strength of a submarine by aspect: about 22 dB side-on, 14 on the quarters, 8 nose- or tail-on. */
export const submarineEcho = (aspect: number): number => {
  const s = (d: number) => Math.sin((d * Math.PI) / 180);
  return 8 + 6 * s(2 * aspect) ** 2 + 14 * Math.abs(s(aspect)) ** 10;
};
