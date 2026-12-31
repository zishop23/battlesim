import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { DataSheet } from '../src/sim/datasheet';
import { Performance } from '../src/sim/datasheet';
import { CALM, Environment, type Weather } from '../src/sim/environment';
import { type LatLon } from '../src/sim/geo';
import { KNOT, NM } from '../src/sim/measure';
import { type Budget, chance, dbSum, excess } from '../src/sim/sensors/detect';
import { interceptBudget, radarBudget } from '../src/sim/sensors/radio';
import { type Point3, activeBudget, ambientNoise, passiveBudgets, soundPath, submarineEcho } from '../src/sim/sensors/sound';
import { DDG, FA18, deepSea, nm, realMap, record, sheet, HERE, north } from './helpers';


const sea = (w: Partial<Weather> = {}) => new Environment(1, { ...CALM, ...w }, deepSea, 0, 4);
/** Farthest range at which detection on one look stays at least as likely as this. */
function reach(budget: (range: number) => Budget, step = 200, far = 700e3, floor = 0): number {
  let last = 0;
  for (let r = step; r <= far; r += step) { if (excess(budget(r)) >= floor) last = r; else if (last) break; }
  return last;
}
const perf = (s: DataSheet) => new Performance(s);
const sensorOf = (s: DataSheet, id: string) => perf(s).sensors.find((x) => x.sheet.id === id)!.figures;

function radarReach(on: DataSheet, id: string, altitude: number, targetHeight: number, rcs: number, opts: { env?: Environment; closing?: number } = {}): number {
  const f = sensorOf(on, id), env = opts.env ?? sea();
  const figures = { hz: f.get('frequency'), referenceRange: f.get('referenceRange'), beam: f.get('beamwidth'), cell: f.get('rangeCell'), clutterRejection: f.get('clutterRejection') };
  return Math.min(f.get('maxRange'), reach((r) => radarBudget(env, figures, HERE, altitude + f.get('height'), north(r), targetHeight, r, rcs, opts.closing ?? 250)));
}

describe('the detection rule', () => {
  it('is an even chance at zero excess and falls away smoothly', () => {
    expect(chance(0, 3)).toBeCloseTo(0.5, 6);
    expect(chance(3, 3)).toBeCloseTo(0.8413, 3);
    expect(chance(-6, 3)).toBeCloseTo(0.0228, 3);
    const f = sensorOf(DDG, 'spy-1d'), fig = { hz: f.get('frequency'), referenceRange: f.get('referenceRange'), beam: f.get('beamwidth'), cell: f.get('rangeCell'), clutterRejection: f.get('clutterRejection') };
    const at = [200, 250, 300, 350, 400].map((km) => [km, chance(excess(radarBudget(sea(), fig, HERE, 16, north(km * 1000), 12000, km * 1000, 0, 250)), 4)] as const);
    console.log(`  SPY-1D(V), one look at a 1 m² target at 39,000 ft: ${at.map(([km, p]) => `${km} km ${(100 * p).toFixed(0)}%`).join(', ')}`);
    at.forEach(([, p], i) => { if (i) expect(p).toBeLessThan(at[i - 1]![1]); });
  });
});

describe('radar', () => {
  it('reaches its data-sheet ranges', () => {
    for (const [on, id, alt] of [[DDG, 'spy-1d', 0], [FA18, 'apg-79', 10000], [sheet('j-16'), 'j16-aesa', 10000], [sheet('type-052d'), 'type-346a', 0]] as const) {
      const got = radarReach(on, id, alt, 12000, 0), want = sensorOf(on, id).get('referenceRange');
      record(`${on.shortName} ${id}, 1 m² target at 39,000 ft`, nm(got), nm(want), 'nm');
      expect(Math.abs(got / want - 1)).toBeLessThan(0.02);
    }
    const nose = (t: string) => perf(sheet(t)).signatures.at('radarCrossSection', 0), side = (t: string) => perf(sheet(t)).signatures.at('radarCrossSection', 90);
    record('F/A-18E radar finds a J-16 nose-on', nm(radarReach(FA18, 'apg-79', 10000, 10000, nose('j-16'))), undefined, 'nm');
    record('J-16 radar finds an F/A-18E nose-on', nm(radarReach(sheet('j-16'), 'j16-aesa', 10000, 10000, nose('fa-18e'))), undefined, 'nm');
    record('J-16 radar finds an F/A-18E side-on but closing', nm(radarReach(sheet('j-16'), 'j16-aesa', 10000, 10000, side('fa-18e'))), undefined, 'nm');
    record('KJ-500 radar finds an F/A-18E nose-on', nm(radarReach(sheet('kj-500'), 'kj500-aesa', 8000, 10000, nose('fa-18e'))), undefined, 'nm');
    const ship = radarReach(DDG, 'spy-1d', 0, 38, nose('type-052d'), { closing: 5 }), box = radarReach(DDG, 'spy-1d', 0, 58, side('evergreen-a-class'), { closing: 5 });
    record('destroyer radar finds a Type 052D bow-on; SUBSIM uses 24 nm', nm(ship), 24, 'nm');
    record('destroyer radar finds a big container ship side-on', nm(box), undefined, 'nm');
    expect(nm(ship)).toBeGreaterThan(20); expect(nm(ship)).toBeLessThan(34);
  });

  it('sees less in rain, in sea clutter, and across the line of sight', () => {
    const dry = radarReach(FA18, 'apg-79', 6000, 10, -5), rough = radarReach(FA18, 'apg-79', 6000, 10, -5, { env: sea({ seaState: 6 }) });
    const beam = radarReach(FA18, 'apg-79', 6000, 10, -5, { closing: 4 });
    record('F/A-18E looking down at a 0.3 m² low flyer, sea state 3', nm(dry), undefined, 'nm');
    record('  the same in sea state 6', nm(rough), undefined, 'nm');
    record('  the same, target crossing instead of closing', nm(beam), undefined, 'nm');
    expect(rough).toBeLessThanOrEqual(dry); expect(beam).toBeLessThan(dry * 0.6);
    const storm = sea({ rain: [{ lat: 21.7, lon: 129, radiusNm: 60, rate: 25 }] });
    const x = radarReach(FA18, 'apg-79', 10000, 10000, 7, { env: storm }), clear = radarReach(FA18, 'apg-79', 10000, 10000, 7);
    record('F/A-18E against a J-16, clear air', nm(clear), undefined, 'nm'); record('  through heavy rain (25 mm/h)', nm(x), undefined, 'nm');
    expect(x).toBeLessThan(clear * 0.8);
  });

  it('is heard further than it sees', () => {
    const f = sensorOf(sheet('type-052d'), 'type-346a'), e = sensorOf(DDG, 'slq-32');
    const ship = reach((r) => interceptBudget(sea(), HERE, f.get('height'), north(r), e.get('height'), r, f.get('frequency'), f.get('power'), e.get('sensitivity')));
    const see = radarReach(sheet('type-052d'), 'type-346a', 0, 40, 30, { closing: 5 });
    record('Type 052D radar sees a destroyer bow-on', nm(see), undefined, 'nm');
    record('  and is intercepted by that destroyer; SUBSIM uses 65 nm', nm(ship), 65, 'nm');
    expect(ship).toBeGreaterThan(see * 1.3);
  });
});

// ---------- sound ----------

const SUBSIM: { tl: [number, number, number, number, number, number, number][]; ambient: [number, number]; echo: [number, number][] } =
  JSON.parse(readFileSync('tests/subsim-reference.json', 'utf8'));
/** SUBSIM's fixed test ocean: 5,000 m deep, sea state 3, layer loss 16 dB, convergence zone at 33 nm. */
const subsimSea = (layer: number) => Object.assign(sea({ layer }), { layerLoss: 16, convergenceRange: 33 * NM });

/** SUBSIM's figures for submarines that get their own data sheets in step 4. */
const YUAN = { name: 'Type 039C at 5 kn', noise: 117 }, SHANG = { name: 'Type 093B at 8 kn', noise: 129 + 20 * Math.log10(8 / 5) };

describe('sound', () => {
  it('matches SUBSIM', () => {
    let worst = 0;
    for (const [layer, d1, d2, hz, absorption, range, want] of SUBSIM.tl) {
      const got = soundPath(subsimSea(layer), { pos: HERE, depth: d1 }, { pos: north(range * NM), depth: d2 }, hz, absorption).loss;
      worst = Math.max(worst, Math.abs(got - want));
    }
    console.log(`  transmission loss, ${SUBSIM.tl.length} cases of depth, pitch, layer and range: largest difference from SUBSIM ${worst.toFixed(3)} dB`);
    expect(worst).toBeLessThan(0.05);
    expect(ambientNoise(subsimSea(72), { pos: HERE, depth: 8 })).toBeCloseTo(SUBSIM.ambient[0], 6);
    expect(ambientNoise(subsimSea(72), { pos: HERE, depth: 132 })).toBeCloseTo(SUBSIM.ambient[1], 6);
    for (const [a, want] of SUBSIM.echo) expect(submarineEcho(a)).toBeCloseTo(want, 2);
  });

  const hull = sensorOf(DDG, 'sqs-53c'), array = sensorOf(DDG, 'tb-37');
  const ears = (env: Environment, id: 'hull' | 'array', knots: number, layer: number) => {
    const f = id === 'hull' ? hull : array, at: Point3 = { pos: HERE, depth: id === 'hull' ? 8 : layer ? layer + 60 : 80 };
    const self = f.get('selfNoise') + 30 * Math.log10(Math.max(5, knots) / 10) + (id === 'array' ? 2.5 * Math.max(0, knots - 12) : 0);
    return { at, ear: { gain: f.get('gain'), hz: f.get('listenFrequency'), noise: dbSum(ambientNoise(env, at), self), tonePenalty: id === 'hull' ? 6 : 0 } };
  };
  const passive = (id: 'hull' | 'array', knots: number, layer: number, noise: number, tones: number, depth: number, far = 28 * NM) => {
    const env = subsimSea(layer), { at, ear } = ears(env, id, knots, layer);
    return nm(reach((r) => {
      const b = passiveBudgets(env, { pos: north(r), depth }, noise, tones, at, ear);
      return excess(b.broadband) > excess(b.narrowband) ? b.broadband : b.narrowband;
    }, 0.1 * NM, far));
  };
  const echo = (layer: number, depth: number, aspect: number) => {
    const env = subsimSea(layer), { at, ear } = ears(env, 'hull', 10, layer);
    return nm(reach((r) => activeBudget(env, at, hull.get('pingLevel'), hull.get('pingFrequency'), { pos: north(r), depth }, submarineEcho(aspect), ear.gain, ear.noise), 0.1 * NM, 28 * NM));
  };

  it('finds submarines at SUBSIM ranges, with and without the layer', () => {
    // Direct-path ranges worked out with SUBSIM's own code for the same sonar, sea and submarine.
    const want: Record<string, number[]> = { 'hull 117': [0.8, 0.5, 0.7], 'array 117': [1.5, 1.8, 1.8], 'hull 133': [2.9, 1.1, 1.4], 'array 133': [4.8, 5.3, 5.3] };
    for (const s of [YUAN, SHANG]) for (const id of ['hull', 'array'] as const) {
      const got = [0, 72, 150].map((layer) => passive(id, 10, layer, s.noise, -14, layer ? layer + 60 : 130)), ref = want[`${id} ${Math.round(s.noise)}`]!;
      console.log(`  ${id === 'hull' ? 'hull sonar  ' : 'towed array '} hears a ${s.name}, submarine below the layer: no layer ${got[0]!.toFixed(1)} nm, 72 m layer ${got[1]!.toFixed(1)}, 150 m layer ${got[2]!.toFixed(1)} (SUBSIM ${ref.join(', ')})`);
      got.forEach((g, i) => expect(Math.abs(g - ref[i]!)).toBeLessThan(0.35));
    }
    const ping = [0, 72, 150].map((layer) => [echo(layer, layer ? layer + 60 : 130, 0), echo(layer, layer ? layer + 60 : 130, 90)]);
    console.log(`  hull sonar echo off a submarine below the layer, nose-on and side-on: no layer ${ping[0]!.map((x) => x.toFixed(1)).join(' and ')} nm, 72 m ${ping[1]!.map((x) => x.toFixed(1)).join(' and ')}, 150 m ${ping[2]!.map((x) => x.toFixed(1)).join(' and ')} (SUBSIM at 5 kHz: 6.0 and 8.3, 2.2 and 3.5, 2.3 and 3.2)`);
    expect(ping[1]![0]).toBeLessThan(ping[0]![0]! * 0.7);
  });

  it('hears ships far off, less when the listener speeds up', () => {
    for (const t of ['evergreen-a-class', 'vlcc', 'type-052d', 'type-054a']) {
      const p = perf(sheet(t)).signatures, at = (id: 'hull' | 'array', knots: number, layer: number) => passive(id, knots, layer, p.at('noise', 15 * KNOT), p.get('toneStrength'), 6, 120 * NM);
      console.log(`  ${sheet(t).shortName} at 15 kn: towed array ${at('array', 10, 0).toFixed(0)} nm (no layer), ${at('array', 10, 72).toFixed(0)} (72 m layer); hull sonar ${at('hull', 10, 72).toFixed(0)} at 10 kn, ${at('hull', 25, 72).toFixed(0)} at 25 kn`);
      expect(at('hull', 25, 72)).toBeLessThan(at('hull', 10, 72));
      expect(at('array', 25, 72)).toBeLessThan(at('array', 10, 72));
    }
  });

  it('has a layer that follows the season and the water depth', () => {
    const at = (month: number, p: LatLon, terrain = deepSea) => { const out: number[] = []; for (let s = 1; s <= 100; s++) out.push(new Environment(s, CALM, terrain, 0, month).layer(p) ?? 0); return out.sort((a, b) => a - b); };
    const miyako = { lat: 25.4, lon: 126.2 };
    for (const [name, m] of [['January', 1], ['April', 4], ['July', 7], ['October', 10]] as const) { const d = at(m, miyako); console.log(`  sound layer at the Miyako Strait in ${name}, 100 seeds: 5% ${d[5]!.toFixed(0)}, middle ${d[50]!.toFixed(0)}, 95% ${d[95]!.toFixed(0)} m`); }
    expect(at(1, miyako)[50]!).toBeGreaterThan(at(7, miyako)[50]!);
    expect(at(1, { lat: 24.6, lon: 119.4 }, realMap())[95]!).toBeLessThan(80); // the Taiwan Strait is too shallow for a deep one
  });
});
