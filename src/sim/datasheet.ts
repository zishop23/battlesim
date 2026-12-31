import { toSI } from './measure';
import { type Rng, triangular } from './rng';

export type Domain = 'surface' | 'air'; // later: 'subsurface', 'ground'

/** One published or estimated figure: a likely value, the range it could truly lie in, and where it came from. */
export interface Figure { value: number; min: number; max: number; unit: string; source: string }
/** A figure that varies with another: points are [x, value, min, max] in rising x. */
export interface Curve { xUnit: string; unit: string; points: [number, number, number, number][]; source: string }

/**
 * A top-down outline in metres: x to starboard, y forward, origin amidships.
 * `half` shapes list the starboard side only, from the centreline at the bow back to the
 * centreline at the stern, and are mirrored.
 */
export interface OutlinePart { role: 'hull' | 'detail'; half?: [number, number][]; full?: [number, number][]; bothSides?: boolean }
export interface Silhouette { length: number; parts: OutlinePart[]; source: string }

/** One JSON file per exact type and variant in data/units. Later steps add sections (sensors, signatures, weapons). */
export interface DataSheet {
  id: string; name: string; shortName: string; domain: Domain; role: string;
  /** Letters inside the standard military map symbol. */
  symbol: string; notes?: string;
  figures: Record<string, Figure>;
  curves: Record<string, Curve>;
  silhouette: Silhouette;
}

/** The figures every type of a domain must have; checked when a sheet is loaded. */
const REQUIRED: Record<Domain, { figures: string[]; curves: string[] }> = {
  surface: {
    figures: ['maxSpeed', 'cruiseSpeed', 'acceleration', 'deceleration', 'turnRadius', 'turnSpeedLoss', 'twistRate',
      'draft', 'mastHeight', 'fuelCapacity', 'fuelLowFraction'],
    curves: ['fuelBurn'],
  },
  air: {
    figures: ['cruiseSpeed', 'cruiseAltitude', 'ceiling', 'climbRateMax', 'descentRateMax', 'turnLoad', 'zeroFuelMass',
      'fuelCapacity', 'fuelLowFraction', 'wingArea', 'zeroLiftDrag', 'inducedDrag', 'maxLift', 'thrustDry',
      'thrustAfterburner', 'sfcDry', 'sfcAfterburner', 'idleFuelFlow'],
    curves: ['maxMach', 'waveDrag'],
  },
};

export function checkSheet(raw: unknown): DataSheet {
  const s = raw as DataSheet;
  const fail = (why: string): never => { throw new Error(`Data sheet ${s?.id ?? '?'}: ${why}`); };
  if (!s?.id || !s.name || !s.silhouette?.parts?.length) fail('needs an id, a name and a silhouette');
  const need = REQUIRED[s.domain] ?? fail(`unknown domain "${s.domain}"`);
  for (const f of need.figures) if (!s.figures[f]) fail(`missing figure ${f}`);
  for (const c of need.curves) if (!s.curves[c]) fail(`missing curve ${c}`);
  const ordered = (v: number, lo: number, hi: number) => lo <= v && v <= hi;
  for (const [k, f] of Object.entries(s.figures)) {
    if (!ordered(f.value, f.min, f.max)) fail(`${k} lies outside its own range`);
    if (!f.source) fail(`${k} has no source`);
    toSI(1, f.unit);
  }
  for (const [k, c] of Object.entries(s.curves)) {
    if (!c.source) fail(`${k} has no source`);
    toSI(1, c.unit); toSI(1, c.xUnit);
    c.points.forEach(([x, v, lo, hi], i) => {
      if (!ordered(v, lo, hi)) fail(`${k} at ${x} lies outside its own range`);
      if (i && x <= c.points[i - 1]![0]) fail(`${k} points must rise`);
    });
  }
  return s;
}

/**
 * What a type can really do in this run, in SI. With a random stream, each figure is drawn
 * once within its published range, so nobody knows the exact performance; without one,
 * the likely values are used.
 */
export class Performance {
  private figures = new Map<string, number>();
  private curves = new Map<string, [number, number][]>();

  constructor(readonly sheet: DataSheet, rng?: Rng) {
    for (const k of Object.keys(sheet.figures).sort()) {
      const f = sheet.figures[k]!;
      this.figures.set(k, toSI(rng ? triangular(rng.next(), f.min, f.value, f.max) : f.value, f.unit));
    }
    for (const k of Object.keys(sheet.curves).sort()) {
      const c = sheet.curves[k]!, u = rng?.next(); // one draw for the whole curve keeps its shape
      this.curves.set(k, c.points.map(([x, v, lo, hi]) =>
        [toSI(x, c.xUnit), toSI(u === undefined ? v : triangular(u, lo, v, hi), c.unit)]));
    }
  }

  get(figure: string): number {
    const v = this.figures.get(figure);
    if (v === undefined) throw new Error(`${this.sheet.id} has no figure ${figure}`);
    return v;
  }

  /** Straight-line interpolation, flat beyond the ends. */
  at(curve: string, x: number): number {
    const p = this.curves.get(curve);
    if (!p) throw new Error(`${this.sheet.id} has no curve ${curve}`);
    if (x <= p[0]![0]) return p[0]![1];
    for (let i = 1; i < p.length; i++) {
      const [x1, y1] = p[i]!;
      if (x <= x1) { const [x0, y0] = p[i - 1]!; return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0); }
    }
    return p[p.length - 1]![1];
  }
}
