import type { LatLon } from './geo';
import { NM, clamp } from './measure';
import { Rng } from './rng';
import type { Terrain } from './terrain';

export interface Weather {
  /** Douglas sea state, 0-6. */
  seaState: number;
  windKn: number;
  /** Direction the wind blows toward, degrees true. */
  windToward: number;
  /** Showers at the start; they drift with the wind. Rate in mm per hour. */
  rain?: { lat: number; lon: number; radiusNm: number; rate: number }[];
  /** Fixes the sound layer everywhere at this depth in metres (0 = none). Left out, it follows season and place. */
  layer?: number;
}
export const CALM: Weather = { seaState: 3, windKn: 12, windToward: 225 };

/** Usual depth of the sound layer in metres, by season, from SUBSIM's real places. */
const LAYER_CLIMATE: { lat: number; lon: number; winter: Range; spring: Range; summer: Range; autumn: Range }[] = [
  { lat: 20.3, lon: 121.4, winter: [60, 100], spring: [30, 60], summer: [20, 45], autumn: [35, 70] },   // Luzon Strait
  { lat: 25.4, lon: 126.2, winter: [70, 120], spring: [35, 70], summer: [18, 40], autumn: [35, 75] },   // Miyako Strait
  { lat: 16.3, lon: 113.4, winter: [60, 100], spring: [25, 50], summer: [20, 45], autumn: [35, 70] },   // South China Sea
];
type Range = [number, number];
const SEASONS = ['winter', 'spring', 'summer', 'autumn'] as const;

/**
 * Sea and sky. Everything here is worked out from the seed, the scenario, the place and the time,
 * so it holds no changing state of its own.
 */
export class Environment {
  /** Seconds since the start; the world keeps this up to date. */
  time = 0;
  /** Range of the first convergence zone in metres. */
  readonly convergenceRange: number;
  readonly layerLoss: number;
  private season: (typeof SEASONS)[number];
  private depthDraw: number;
  private eddies: { kx: number; ky: number; phase: number; size: number }[] = [];
  private lossWave: { kx: number; ky: number; phase: number };

  constructor(seed: number, readonly weather: Weather, readonly terrain: Terrain, private startMs: number, month: number) {
    const r = Rng.stream(seed, 'ocean'), between = (a: number, b: number) => a + (b - a) * r.next();
    this.season = SEASONS[Math.floor((month % 12) / 3)]!;
    this.depthDraw = r.next();
    this.convergenceRange = between(31, 35) * NM;
    this.layerLoss = between(14, 18);
    for (let i = 0; i < 3; i++) {
      const k = between(0.02, 0.07), a = between(0, 2 * Math.PI);
      this.eddies.push({ kx: k * Math.cos(a), ky: k * Math.sin(a), phase: between(0, 2 * Math.PI), size: 18 * between(0.5, 1) });
    }
    this.lossWave = { kx: between(-0.05, 0.05), ky: between(-0.05, 0.05), phase: between(0, 2 * Math.PI) };
  }

  get seaState(): number { return this.weather.seaState; }

  waterDepth(p: LatLon): number { const e = this.terrain.elevation(p); return e === null ? 5000 : -e; }

  /**
   * Depth of the sound layer in metres, or null where there is none: water too shallow, or the
   * surface warmed or mixed away. It varies with eddies tens of miles across, and shoals on calm afternoons.
   */
  layer(p: LatLon): number | null {
    let L: number;
    if (this.weather.layer !== undefined) L = this.weather.layer;
    else {
      let sum = 0, weights = 0;
      for (const c of LAYER_CLIMATE) {
        const w = 1 / (1 + (p.lat - c.lat) ** 2 + (p.lon - c.lon) ** 2), [lo, hi] = c[this.season];
        sum += w * (lo + (hi - lo) * this.depthDraw); weights += w;
      }
      L = sum / weights;
      const { x, y } = plane(p);
      for (const e of this.eddies) L += e.size * Math.sin(e.kx * x + e.ky * y + e.phase);
      const hour = ((this.startMs / 3600e3 + this.time / 3600 + p.lon / 15) % 24 + 24) % 24;
      if (this.seaState <= 2 && hour >= 12 && hour <= 19) L -= Math.max(0, L - 30) * 0.8 * Math.sin(((hour - 12) / 7) * Math.PI);
      L = Math.min(L, 320);
    }
    if (L < 20) return null;
    return this.waterDepth(p) > L + 12 ? L : null;
  }

  /** Loss in dB for shallow-angle sound crossing the layer here. */
  crossingLoss(p: LatLon): number {
    if (this.weather.layer !== undefined) return this.layerLoss;
    const { x, y } = plane(p), w = this.lossWave;
    return clamp(this.layerLoss + 3 * Math.sin(w.kx * x + w.ky * y + w.phase) - (this.seaState >= 5 ? 3 : 0), 8, 22);
  }

  /** Rain rate in mm per hour. */
  rain(p: LatLon): number {
    let most = 0;
    for (const c of this.rainCells()) {
      const d = Math.hypot(p.lat - c.lat, (p.lon - c.lon) * c.squeeze) * 60;
      if (d < c.radiusNm) most = Math.max(most, c.rate * (1 - (0.6 * d) / c.radiusNm));
    }
    return most;
  }

  /** The rain areas where the wind has carried them by now. */
  rainCells(): RainCell[] {
    if (this.cellsAt !== this.time) {
      const moved = (this.weather.windKn * this.time) / 3600 / 60, a = (this.weather.windToward * Math.PI) / 180;
      this.cells = (this.weather.rain ?? []).map((c) => {
        const lat = c.lat + moved * Math.cos(a);
        return { ...c, lat, lon: c.lon + (moved * Math.sin(a)) / Math.cos((c.lat * Math.PI) / 180), squeeze: Math.cos((lat * Math.PI) / 180) };
      });
      this.cellsAt = this.time;
    }
    return this.cells;
  }
  private cells: RainCell[] = [];
  private cellsAt = NaN;
}
/** `squeeze` is how much narrower a degree of longitude is than one of latitude there. */
interface RainCell { lat: number; lon: number; radiusNm: number; rate: number; squeeze: number }

/** Nautical miles east and north of a point in the middle of the theatre; good enough for slow variations. */
const plane = (p: LatLon) => ({ x: (p.lon - 124) * 60 * Math.cos((p.lat * Math.PI) / 180), y: (p.lat - 25) * 60 });
