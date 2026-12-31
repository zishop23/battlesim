import { type LatLon, greatCirclePath } from './geo';

/** Ground height in metres above sea level (negative = sea floor), or null where no map data is loaded. */
export interface Terrain {
  elevation(p: LatLon): number | null;
  /** The highest ground anywhere on the map, so high flyers need not look for hills. */
  highest: number;
}

export interface Bounds { west: number; south: number; east: number; north: number }

/** See docs/MAP_DATA.md for the file format. */
export interface GridInfo {
  name: string; bounds: Bounds; tileDeg: number; cellsPerDeg: number;
  tiles: { south: number; west: number; file: string }[];
}
export interface MapManifest { coast: string[]; grids: GridInfo[]; credits: string[] }

const tileKey = (south: number, west: number) => (south + 90) * 1000 + west;

/** Decodes one unzipped grid tile: little-endian 16-bit differences along each row, rows north to south. */
export function decodeTile(bytes: Uint8Array, samples: number): Int16Array {
  if (bytes.byteLength !== samples * samples * 2) {
    throw new Error(`Map tile has ${bytes.byteLength} bytes, expected ${samples * samples * 2}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Int16Array(samples * samples);
  for (let r = 0, i = 0; r < samples; r++) {
    let v = 0;
    for (let c = 0; c < samples; c++, i++) out[i] = v += view.getInt16(i * 2, true);
  }
  return out;
}

/** Any number of grids, finest first in the manifest; later rings of the map are just more grids. */
export class GridTerrain implements Terrain {
  highest = 0;
  private grids: { info: GridInfo; n: number; tiles: Map<number, Int16Array> }[];

  constructor(grids: GridInfo[]) {
    this.grids = grids.map((info) => ({ info, n: info.tileDeg * info.cellsPerDeg, tiles: new Map() }));
  }

  addTile(grid: string, south: number, west: number, unzipped: Uint8Array): Int16Array {
    const g = this.grids.find((x) => x.info.name === grid);
    if (!g) throw new Error(`No map grid "${grid}"`);
    const data = decodeTile(unzipped, g.n + 1);
    for (const h of data) if (h > this.highest) this.highest = h;
    g.tiles.set(tileKey(south, west), data);
    return data;
  }

  elevation(p: LatLon): number | null {
    for (const { info, n, tiles } of this.grids) {
      const b = info.bounds;
      if (p.lat < b.south || p.lat > b.north || p.lon < b.west || p.lon > b.east) continue;
      const south = b.south + Math.min(Math.floor((p.lat - b.south) / info.tileDeg) * info.tileDeg, b.north - b.south - info.tileDeg);
      const west = b.west + Math.min(Math.floor((p.lon - b.west) / info.tileDeg) * info.tileDeg, b.east - b.west - info.tileDeg);
      const t = tiles.get(tileKey(south, west));
      if (!t) continue;
      const x = (p.lon - west) * info.cellsPerDeg, y = (south + info.tileDeg - p.lat) * info.cellsPerDeg;
      const c = Math.min(Math.floor(x), n - 1), r = Math.min(Math.floor(y), n - 1);
      const fx = x - c, fy = y - r, i = r * (n + 1) + c, j = i + n + 1;
      return (t[i]! * (1 - fx) + t[i + 1]! * fx) * (1 - fy) + (t[j]! * (1 - fx) + t[j + 1]! * fx) * fy;
    }
    return null;
  }
}

/** True where a ship needing this much water would touch bottom. Unmapped sea is taken as deep. */
export function tooShallow(terrain: Terrain, p: LatLon, waterNeeded: number): boolean {
  const e = terrain.elevation(p);
  return e !== null && e > -waterNeeded;
}

/** The first point along the great circle from a to b that is too shallow, or null. */
export function firstShoal(terrain: Terrain, a: LatLon, b: LatLon, waterNeeded: number): LatLon | null {
  return greatCirclePath(a, b, 900).find((p) => tooShallow(terrain, p, waterNeeded)) ?? null;
}
