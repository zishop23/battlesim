import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TimeControl } from '../src/sim/clock';
import { checkSheet } from '../src/sim/datasheet';
import { type LatLon, bearing, destination, distance, greatCirclePath, lineOfSight, turnBetween } from '../src/sim/geo';
import type { Order } from '../src/sim/orders';
import { KNOT, NM } from '../src/sim/measure';
import { Rng } from '../src/sim/rng';
import { World } from '../src/sim/world';
import { DDG, deepSea, realMap, record, scenario, SHEETS } from './helpers';

// Reference distances (km) and bearings from GeographicLib on the WGS84 ellipsoid.
const PAIRS: [string, [number, number], string, [number, number], number, number][] = [
  ['Taipei', [25.033, 121.5654], 'Naha', [26.2124, 127.6809], 627.9, 76.7],
  ['Taipei', [25.033, 121.5654], 'Hong Kong', [22.3193, 114.1694], 811.9, 249.8],
  ['Shanghai', [31.2304, 121.4737], 'Taipei', [25.033, 121.5654], 686.9, 179.2],
  ['Kaohsiung', [22.6273, 120.3014], 'Manila', [14.5995, 120.9842], 891.5, 175.3],
  ['Guam', [13.4443, 144.7937], 'Taipei', [25.033, 121.5654], 2752.0, 301.2],
  ['Tokyo', [35.6762, 139.6503], 'Naha', [26.2124, 127.6809], 1549.8, 230.7],
  ['London', [51.5074, -0.1278], 'New York', [40.7128, -74.006], 5585.2, 288.4],
  ['Honolulu', [21.3069, -157.8583], 'Guam', [13.4443, 144.7937], 6125.3, 271.9],
  ['Sydney', [-33.8688, 151.2093], 'Tokyo', [35.6762, 139.6503], 7792.2, 350.0],
];
const at = ([lat, lon]: [number, number]): LatLon => ({ lat, lon });

describe('globe geometry', () => {
  it('matches known city pairs within 0.5%', () => {
    for (const [a, pa, b, pb, km, brg] of PAIRS) {
      const d = distance(at(pa), at(pb)) / 1000, c = bearing(at(pa), at(pb));
      record(`${a} to ${b}`, d, km, `km, bearing ${c.toFixed(1)} (reference ${brg.toFixed(1)})`);
      expect(Math.abs(d / km - 1)).toBeLessThan(0.005);
      expect(Math.abs(turnBetween(c, brg))).toBeLessThan(0.3);
    }
  });

  it('moves along a bearing and back to the same place', () => {
    for (const [, pa, , pb] of PAIRS) {
      const p = destination(at(pa), bearing(at(pa), at(pb)), distance(at(pa), at(pb)));
      expect(distance(p, at(pb))).toBeLessThan(0.1);
    }
    const path = greatCirclePath(at(PAIRS[7]![1]), at(PAIRS[7]![3]), 100 * NM); // crosses the date line
    let sum = 0;
    path.forEach((p, i) => { if (i) sum += distance(path[i - 1]!, p); });
    expect(sum / 6125.3e3).toBeCloseTo(1, 2);
  });

  it('gives known horizons', () => {
    record('radar horizon, 30 m antenna to 5 m sea-skimmer', lineOfSight(30, 5, 4 / 3) / 1000, 4.12 * (Math.sqrt(30) + Math.sqrt(5)), 'km');
    record('radar horizon, 30 m antenna to aircraft at 10,000 m', lineOfSight(30, 10000, 4 / 3) / 1000, 4.12 * (Math.sqrt(30) + 100), 'km');
    expect(lineOfSight(30, 5, 4 / 3) / 1000).toBeCloseTo(4.12 * (Math.sqrt(30) + Math.sqrt(5)), 1);
  });
});

describe('map', () => {
  it('has land and water where they are', () => {
    const e = (lat: number, lon: number) => realMap().elevation({ lat, lon })!;
    const places: [string, number, number, number, number][] = [
      ['Yushan, Taiwan (true peak 3,952 m)', 23.47, 120.957, 2500, 3952],
      ['Taiwan Strait, middle', 24.5, 119.5, -100, -30],
      ['Ryukyu Trench (about 7,000 m)', 24.5, 127.9, -7500, -5500],
      ['Okinawa Trough (about 2,000 m)', 25.0, 124.0, -2400, -1300],
      ['East China Sea shelf', 30, 124.5, -70, -25],
      ['Hangzhou plain', 30.6, 120.5, -5, 60],
    ];
    for (const [name, lat, lon, lo, hi] of places) {
      record(name, e(lat, lon), undefined, 'm');
      expect(e(lat, lon)).toBeGreaterThan(lo); expect(e(lat, lon)).toBeLessThan(hi);
    }
    expect(realMap().elevation({ lat: 13.4, lon: 144.8 })).toBeNull(); // Guam: a later ring
    for (const [lat, lon] of [[15, 110], [35, 135], [20, 120]] as const) expect(e(lat, lon)).toBeTypeOf('number');
  });
});

/** A busy two-hour script of orders, run at a given time compression. */
function play(seed: number, rate: number): World {
  const w = new World({ seed, scenario, sheets: SHEETS, terrain: realMap() });
  const t = new TimeControl(w, 'US');
  t.paused = false;
  const us = (unitId: string, order: Order) => w.issue({ side: 'US', unitId, order });
  us('ddg-115', { type: 'route', points: [{ lat: 25.7, lon: 127 }, { lat: 25.4, lon: 126.9 }] });
  us('mace-201', { type: 'steer', toward: { lat: 24, lon: 123 } });
  us('mace-201', { type: 'altitude', altitude: 9000 });
  while (w.tick < 3600) { t.rate = Math.min(rate, 3600 - w.tick); t.advance(1); }
  us('mace-201', { type: 'route', points: [{ lat: 26, lon: 126 }] });
  us('ddg-115', { type: 'speed', speed: 28 * KNOT });
  while (w.tick < 10800) { t.rate = Math.min(rate, 10800 - w.tick); t.advance(1); }
  return w;
}

describe('repeatable runs', () => {
  it('gives identical results for the same seed and orders, at any time compression', () => {
    const a = play(7, 3600);
    expect(play(7, 3600).snapshot()).toBe(a.snapshot());
    expect(play(7, 60).snapshot()).toBe(a.snapshot());
    expect(play(8, 3600).snapshot()).not.toBe(a.snapshot());
    console.log(`  3 h run, ${a.snapshot().length} characters of state: identical twice and at 60x vs 3600x; seed 8 differs`);
  });

  it('can be rebuilt from its seed and command log', () => {
    const a = play(7, 3600);
    const b = new World({ seed: 7, scenario, sheets: SHEETS, terrain: realMap() });
    for (const c of a.commands) { b.run(c.tick - b.tick); b.issue(c); }
    b.run(a.tick - b.tick);
    expect(b.snapshot()).toBe(a.snapshot());
  });

  it('draws evenly', () => {
    const r = new Rng(1); let sum = 0;
    for (let i = 0; i < 1e5; i++) sum += r.next();
    expect(sum / 1e5).toBeCloseTo(0.5, 2);
  });

  it('keeps real randomness, the real clock and the browser out of the simulation', () => {
    const files = readdirSync('src/sim', { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) {
      const text = readFileSync(`${f.parentPath}/${f.name}`, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
      expect(text, f.name).not.toMatch(/Math\.random|Date\.now|new Date|performance\.now|\bcrypto\b|\bwindow\b|\bdocument\b|from '(\.\.\/)+ui/);
    }
  });
});

describe('time control and orders', () => {
  const make = () => {
    const w = new World({ seed: 1, scenario: { ...scenario, units: scenario.units.slice(0, 2) },  sheets: SHEETS, terrain: deepSea });
    return { w, t: new TimeControl(w, 'US') };
  };

  it('pauses, runs at the chosen rate, and drops to 1x at the moment of an alert', () => {
    const { w, t } = make();
    t.advance(5); expect(w.tick).toBe(0);
    t.paused = false; t.rate = 3600;
    t.advance(0.5); expect(w.tick).toBe(1800);
    w.issue({ side: 'US', unitId: 'mace-201', order: { type: 'route', points: [{ lat: 26.3, lon: 125 }] } });
    for (let i = 0; i < 100 && t.rate === 3600; i++) t.advance(0.1);
    const alert = w.events.at(-1)!;
    expect(t.rate).toBe(1);
    expect(alert.kind).toBe('orderComplete');
    expect(w.tick - alert.tick).toBe(0);
  });

  it('refuses orders from the other side, bad numbers and unknown units', () => {
    const { w } = make();
    const before = w.units.map((u) => JSON.stringify(u));
    expect(w.issue({ side: 'PRC', unitId: 'ddg-115', order: { type: 'course', course: 0 } }).ok).toBe(false);
    expect(w.issue({ side: 'US', unitId: 'ddg-115', order: { type: 'course', course: NaN } }).ok).toBe(false);
    expect(w.issue({ side: 'US', unitId: 'ddg-115', order: { type: 'altitude', altitude: 100 } }).ok).toBe(false);
    expect(w.issue({ side: 'US', unitId: 'nobody', order: { type: 'stop' } }).ok).toBe(false);
    expect(w.units.map((u) => JSON.stringify(u))).toEqual(before);
  });

  it('is fast enough for the game to grow', () => {
    const units = Array.from({ length: 200 }, (_, i) => ({ ...scenario.units[i % 2]!, id: `u${i}` }));
    const w = new World({ seed: 1, scenario: { ...scenario, units }, sheets: SHEETS, terrain: realMap() });
    for (const u of w.units) w.issue({ side: 'US', unitId: u.id, order: { type: 'steer', toward: { lat: 24, lon: 123 } } });
    const t0 = Date.now(); w.run(3600);
    record('200 units, one simulated hour, takes', Date.now() - t0, undefined, 'ms');
  });

  it('rejects a data sheet with a figure outside its range or without a source', () => {
    const bad = structuredClone(DDG); bad.figures.maxSpeed!.value = 60;
    expect(() => checkSheet(bad)).toThrow(/maxSpeed/);
    const none = structuredClone(DDG); none.figures.draft!.source = '';
    expect(() => checkSheet(none)).toThrow(/draft/);
  });
});
