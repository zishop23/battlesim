import { toSI } from './measure';
import { Rng, triangular } from './rng';

export type Domain = 'surface' | 'subsurface' | 'air' | 'land'; // later: 'ground', units that move

/** One published or estimated figure: a likely value, the range it could truly lie in, and where it came from. */
export interface Figure { value: number; min: number; max: number; unit: string; source: string }
/** A figure that varies with another: points are [x, value, min, max] in rising x. */
export interface Curve { xUnit: string; unit: string; points: [number, number, number, number][]; source: string }

/**
 * A top-down outline in metres: x to starboard, y forward, origin amidships.
 * `half` shapes list the starboard side only, from the centreline at the bow back to the
 * centreline at the stern, and are mirrored.
 */
export interface OutlinePart { /** raised: what stands out from above and tells types apart: an island, a sail, a canopy. */ role: 'hull' | 'raised' | 'detail'; half?: [number, number][]; full?: [number, number][]; bothSides?: boolean }
export interface Silhouette { length: number; parts: OutlinePart[]; source: string }

export type SensorKind = 'radar' | 'esm' | 'sonar' | 'ais';
/** A sensor fitted to a type, with its own figures. Radars and sonars carry a name others can recognise. */
export interface SensorSheet {
  id: string; kind: SensorKind; name: string;
  /** Where a sonar listens from: in the hull, or towed behind on a cable. */
  mount?: 'hull' | 'towed';
  /** A radar that also measures height. */
  measuresHeight?: boolean;
  /** An ordinary navigation radar: the only one on in the "navigation radar only" state. */
  navigation?: boolean;
  /** Other types that carry this radar but have no sheet yet: intercepting it does not prove the type. */
  alsoFitted?: string;
  figures: Record<string, Figure>;
}
/** What gives a type away: how it looks to each kind of sensor. Aspect is 0 nose-on to 180 tail-on. */
export interface Signatures { figures: Record<string, Figure>; curves: Record<string, Curve> }

/** What a type is, as far as a commander's plot cares. */
export type Category = 'missile' | 'decoy' | 'warship' | 'submarine' | 'merchant ship' | 'fighter' | 'bomber' | 'tanker' | 'early-warning aircraft' | 'air base';

/** Where aircraft land, refuel and wait. `stock` is what it holds for them. */
export interface BaseSheet { serves: 'any' | 'carrier'; stock: Record<string, number>; figures: Record<string, Figure> }

/** How an aircraft takes fuel in the air: a tanker's boom into a receptacle, or its own probe into a trailing hose. */
export type RefuelMethod = 'boom' | 'drogue';
export interface ReceiverSheet { method: RefuelMethod; figures: Record<string, Figure> }
/** What a tanker can pass, and how it flies while doing so. */
export interface TankerSheet { figures: Record<string, Figure> }

/** One JSON file per exact type and variant in data/units. Later steps add sections (weapons, supply). */
export interface DataSheet {
  id: string; name: string; shortName: string; domain: Domain; role: string;
  /** Letters inside the standard military map symbol. */
  symbol: string; notes?: string;
  /** Who operates it: a country code, or 'civil'. */
  country: string; category: Category;
  figures: Record<string, Figure>;
  curves: Record<string, Curve>;
  signatures: Signatures;
  sensors: SensorSheet[];
  silhouette: Silhouette;
  base?: BaseSheet;
  receiver?: ReceiverSheet;
  tanker?: TankerSheet;
  /** Can land on an aircraft carrier. */
  carrier?: boolean;
}

/** The figures every type of a domain must have; checked when a sheet is loaded. */
const REQUIRED: Record<Domain, { figures: string[]; curves: string[] }> = {
  surface: {
    figures: ['maxSpeed', 'cruiseSpeed', 'acceleration', 'deceleration', 'turnRadius', 'turnSpeedLoss', 'twistRate',
      'draft', 'mastHeight', 'fuelCapacity', 'fuelLowFraction'],
    curves: ['fuelBurn'],
  },
  // Fuel is kilograms for a ship and percent of the battery for a conventional submarine; a reactor burns nothing worth counting.
  subsurface: {
    figures: ['maxSpeed', 'quietSpeed', 'cavitationSpeed', 'cruiseSpeed', 'acceleration', 'deceleration', 'turnRadius', 'turnSpeedLoss', 'twistRate',
      'testDepth', 'periscopeDepth', 'depthRate', 'chargeRate', 'fuelCapacity', 'fuelLowFraction'],
    curves: ['fuelBurn'],
  },
  air: {
    figures: ['cruiseSpeed', 'cruiseAltitude', 'ceiling', 'climbRateMax', 'descentRateMax', 'turnLoad', 'zeroFuelMass',
      'fuelCapacity', 'fuelLowFraction', 'wingArea', 'zeroLiftDrag', 'inducedDrag', 'maxLift', 'thrustDry',
      'thrustAfterburner', 'sfcDry', 'sfcAfterburner', 'idleFuelFlow'],
    curves: ['maxMach', 'waveDrag'],
  },
  land: { figures: [], curves: [] }, // a fixed place
};

const SENSOR_FIGURES: Record<SensorKind, string[]> = {
  radar: ['frequency', 'power', 'referenceRange', 'maxRange', 'beamwidth', 'rangeCell', 'clutterRejection', 'height',
    'fieldOfView', 'lookTime', 'bearingError', 'rangeError'],
  esm: ['sensitivity', 'height', 'lookTime', 'bearingError'],
  ais: ['frequency', 'power', 'sensitivity', 'height', 'lookTime', 'positionError'],
  sonar: ['gain', 'listenFrequency', 'selfNoise', 'selfNoiseSlope', 'beamwidth', 'bearingError', 'lookTime', 'depth',
    'blindAhead', 'blindAstern'],
};
const BASE_FIGURES = ['launchInterval', 'recoveryInterval', 'crews', 'refuelTime', 'turnaround', 'spots'];
const TANKER_FIGURES = ['boomRate', 'drogueRate', 'drogues', 'maxOffload', 'hookUp', 'speed', 'altitude'];
const SIGNATURE_CURVES: Record<Domain, string[]> = {
  surface: ['radarCrossSection', 'infrared', 'sonarEcho', 'noise'], subsurface: ['sonarEcho'], air: ['radarCrossSection', 'infrared'], land: [],
};

export function checkSheet(raw: unknown): DataSheet {
  const s = raw as DataSheet;
  const fail = (why: string): never => { throw new Error(`Data sheet ${s?.id ?? '?'}: ${why}`); };
  if (!s?.id || !s.name || !s.silhouette?.parts?.length) fail('needs an id, a name and a silhouette');
  for (const p of s.silhouette.parts) if (!['hull', 'raised', 'detail'].includes(p.role) || (p.half ?? p.full ?? []).length < 3) fail('silhouette: a part needs a known role and at least three points');
  if (!s.country || !s.category) fail('needs a country and a category');
  if (!s.signatures || !s.sensors) fail('needs signatures and sensors');
  const need = REQUIRED[s.domain] ?? fail(`unknown domain "${s.domain}"`);
  checkFigures(s, need.figures, need.curves, fail);
  checkFigures(s.signatures, s.domain === 'surface' ? ['toneStrength'] : s.domain === 'subsurface' ? ['toneStrength', 'baseNoise', 'plantNoise', 'mastEcho'] : [], SIGNATURE_CURVES[s.domain], (why) => fail(`signatures: ${why}`));
  for (const x of s.sensors) {
    const wrong = (why: string) => fail(`sensor ${x.id}: ${why}`);
    if (!x.id || !x.name || !SENSOR_FIGURES[x.kind]) wrong('needs an id, a name and a known kind');
    if (x.kind === 'sonar' && !x.mount) wrong('needs a mount');
    checkFigures(x, SENSOR_FIGURES[x.kind], [], wrong);
  }
  if (s.base) checkFigures(s.base, BASE_FIGURES, [], (why) => fail(`base: ${why}`));
  if (s.tanker) checkFigures(s.tanker, TANKER_FIGURES, [], (why) => fail(`tanker: ${why}`));
  if (s.receiver) checkFigures(s.receiver, ['rate'], [], (why) => fail(`receiver: ${why}`));
  if (s.receiver && s.receiver.method !== 'boom' && s.receiver.method !== 'drogue') fail('receiver: unknown method');
  return s;
}

function checkFigures(s: { figures: Record<string, Figure>; curves?: Record<string, Curve> }, figures: string[], curves: string[], fail: (why: string) => never): void {
  for (const f of figures) if (!s.figures[f]) fail(`missing figure ${f}`);
  for (const c of curves) if (!s.curves?.[c]) fail(`missing curve ${c}`);
  const ordered = (v: number, lo: number, hi: number) => lo <= v && v <= hi;
  for (const [k, f] of Object.entries(s.figures)) {
    if (!ordered(f.value, f.min, f.max)) fail(`${k} lies outside its own range`);
    if (!f.source) fail(`${k} has no source`);
    toSI(1, f.unit);
  }
  for (const [k, c] of Object.entries(s.curves ?? {})) {
    if (!c.source) fail(`${k} has no source`);
    toSI(1, c.unit); toSI(1, c.xUnit);
    c.points.forEach(([x, v, lo, hi], i) => {
      if (!ordered(v, lo, hi)) fail(`${k} at ${x} lies outside its own range`);
      if (i && x <= c.points[i - 1]![0]) fail(`${k} points must rise`);
    });
  }
}

/**
 * A set of figures in SI. With a random stream, each is drawn once within its published range,
 * so nobody knows the exact performance; without one, the likely values are used.
 */
export class Figures {
  private figures = new Map<string, number>();
  private curves = new Map<string, [number, number][]>();

  constructor(private label: string, from: { figures: Record<string, Figure>; curves?: Record<string, Curve> }, rng?: Rng) {
    for (const k of Object.keys(from.figures).sort()) {
      const f = from.figures[k]!;
      this.figures.set(k, toSI(rng ? triangular(rng.next(), f.min, f.value, f.max) : f.value, f.unit));
    }
    const curves = from.curves ?? {};
    for (const k of Object.keys(curves).sort()) {
      const c = curves[k]!, u = rng?.next(); // one draw for the whole curve keeps its shape
      this.curves.set(k, c.points.map(([x, v, lo, hi]) =>
        [toSI(x, c.xUnit), toSI(u === undefined ? v : triangular(u, lo, v, hi), c.unit)]));
    }
  }

  has(figure: string): boolean { return this.figures.has(figure); }

  get(figure: string): number {
    const v = this.figures.get(figure);
    if (v === undefined) throw new Error(`${this.label} has no figure ${figure}`);
    return v;
  }

  /** Straight-line interpolation, flat beyond the ends. */
  at(curve: string, x: number): number {
    const p = this.curves.get(curve);
    if (!p) throw new Error(`${this.label} has no curve ${curve}`);
    if (x <= p[0]![0]) return p[0]![1];
    for (let i = 1; i < p.length; i++) {
      const [x1, y1] = p[i]!;
      if (x <= x1) { const [x0, y0] = p[i - 1]!; return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0); }
    }
    return p[p.length - 1]![1];
  }
}

export interface FittedSensor { sheet: SensorSheet; figures: Figures }

/**
 * What a type can really do in this run. Its movement, signatures and each sensor draw from
 * separate streams, so adding a sensor does not change how the type flies.
 */
export class Performance extends Figures {
  readonly signatures: Figures;
  readonly sensors: FittedSensor[];
  readonly base: Figures | null;
  readonly tanker: Figures | null;
  readonly receiver: Figures | null;

  constructor(readonly sheet: DataSheet, seed?: number) {
    const stream = (part: string) => (seed === undefined ? undefined : Rng.stream(seed, `type:${sheet.id}${part}`));
    super(sheet.id, sheet, stream(''));
    this.signatures = new Figures(`${sheet.id} signatures`, sheet.signatures, stream(':signatures'));
    this.base = sheet.base ? new Figures(`${sheet.id} base`, sheet.base, stream(':base')) : null;
    this.tanker = sheet.tanker ? new Figures(`${sheet.id} tanker`, sheet.tanker, stream(':tanker')) : null;
    this.receiver = sheet.receiver ? new Figures(`${sheet.id} receiver`, sheet.receiver, stream(':receiver')) : null;
    this.sensors = sheet.sensors.map((x) => ({ sheet: x, figures: new Figures(`${sheet.id} ${x.id}`, x, stream(`:${x.id}`)) }));
  }
}
