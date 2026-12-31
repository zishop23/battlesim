import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { type DataSheet, checkSheet } from '../src/sim/datasheet';
import { CALM, type Weather } from '../src/sim/environment';
import { type LatLon, destination } from '../src/sim/geo';
import { NM } from '../src/sim/measure';
import { GridTerrain, type MapManifest, type Terrain } from '../src/sim/terrain';
import type { Order } from '../src/sim/orders';
import { type Scenario, World, type ScenarioUnit } from '../src/sim/world';

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
export const SHEETS = readdirSync('data/units').map((f) => checkSheet(json(`data/units/${f}`)));
export const sheet = (id: string) => SHEETS.find((s) => s.id === id)!;
export const DDG = sheet('ddg-51-flight-iia');
export const FA18 = sheet('fa-18e');
export const scenario: Scenario = json('data/scenarios/first-watch.json');

/** Endless deep ocean, for measuring performance on its own. */
export const deepSea: Terrain = { elevation: () => -5000, highest: 0 };

let map: GridTerrain;
export function realMap(): GridTerrain {
  if (map) return map;
  const m: MapManifest = json('public/map/manifest.json');
  map = new GridTerrain(m.grids);
  for (const g of m.grids) for (const t of g.tiles) {
    map.addTile(g.name, t.south, t.west, gunzipSync(readFileSync(`public/map/${t.file}`)));
  }
  return map;
}

export function lone(unit: Partial<ScenarioUnit>, opts: { terrain?: Terrain; seed?: number; likelyValues?: boolean } = {}) {
  const world = new World({
    seed: opts.seed ?? 1, sheets: SHEETS, terrain: opts.terrain ?? deepSea, likelyValues: opts.likelyValues ?? true,
    scenario: { ...scenario, units: [{ id: 'u', side: 'US', name: 'Test', type: DDG.id, lat: 20, lon: 128, course: 90, speedKn: 0, fuelFraction: 1, ...unit }] },
  });
  return { world, u: world.units[0]!, order: (order: Order) => world.issue({ side: 'US', unitId: 'u', order }) };
}

/** Prints one measured number beside its reference. These lines are what CLAUDE.md records. */
export function record(what: string, got: number, want?: number, unit = ''): void {
  const n = (x: number) => (Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(2));
  console.log(`  ${what}: ${n(got)} ${unit}${want === undefined ? '' : ` (reference ${n(want)}, ${(100 * (got / want - 1)).toFixed(2)}%)`}`);
}
export const nm = (metres: number): number => metres / NM;

/** A few units on an endless deep ocean in ordinary weather, radars on and arrays in, each at 21 N 129 E unless placed. */
export const duel = (units: (Partial<ScenarioUnit> & { type: string; side: string })[], opts: { seed?: number; weather?: Weather; sheets?: DataSheet[]; likely?: boolean } = {}) => new World({
  seed: opts.seed ?? 1, sheets: [...SHEETS, ...(opts.sheets ?? [])], terrain: deepSea, likelyValues: opts.likely ?? false,
  scenario: { ...scenario, weather: opts.weather ?? CALM, units: units.map((u, i) => ({ id: `u${i}`, name: `Unit ${i}`, lat: 21, lon: 129, course: 0, speedKn: 0, fuelFraction: 1, emissions: 'radars' as const, towedArray: false, ...u })) },
});

export const HERE: LatLon = { lat: 21, lon: 129 };
export const north = (d: number) => destination(HERE, 0, d);
