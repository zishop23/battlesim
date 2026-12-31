import type { Bounds, GridInfo, GridTerrain, MapManifest } from '../sim/terrain';
import { type View, latitude, northing } from './view';

const LAND = '#4a5147', COAST = '#a9b39a', OUTSIDE = '#0a131b';
/** Depth in metres to colour. The step at 200 m marks the edge of the continental shelf. */
const SEA: [number, [number, number, number]][] = [
  [0, [66, 116, 132]], [50, [54, 102, 121]], [199, [45, 88, 108]], [200, [36, 74, 96]], [1000, [28, 61, 84]],
  [2500, [22, 49, 71]], [4500, [17, 38, 57]], [7500, [11, 24, 39]],
];

function seaColour(depth: number): [number, number, number] {
  const d = Math.max(0, depth);
  for (let i = 1; i < SEA.length; i++) {
    const [d1, c1] = SEA[i]!, [d0, c0] = SEA[i - 1]!;
    if (d <= d1) { const k = (d - d0) / (d1 - d0); return [0, 1, 2].map((j) => c0[j]! + (c1[j]! - c0[j]!) * k) as [number, number, number]; }
  }
  return SEA[SEA.length - 1]![1];
}

interface TileImage { bounds: Bounds; image: HTMLCanvasElement }

/** Paints one depth tile, its rows respaced for the Mercator view, lightly shaded so ridges and trenches show. */
export function paintTile(info: GridInfo, south: number, west: number, data: Int16Array): TileImage {
  const n = info.tileDeg * info.cellsPerDeg, w = n + 1;
  const image = document.createElement('canvas');
  image.width = image.height = n;
  const ctx = image.getContext('2d')!, px = ctx.createImageData(n, n);
  const top = northing(south + info.tileDeg), span = top - northing(south);
  for (let y = 0; y < n; y++) {
    const row = Math.min(n - 1, Math.floor((south + info.tileDeg - latitude(top - (span * (y + 0.5)) / n)) * info.cellsPerDeg));
    for (let x = 0; x < n; x++) {
      const i = row * w + x;
      const e = data[i]!, slope = data[i + w + 1]! - e;
      const light = 1 + Math.max(-0.22, Math.min(0.22, -slope / 2200));
      const c = seaColour(-e), o = (y * n + x) * 4;
      px.data[o] = c[0] * light; px.data[o + 1] = c[1] * light; px.data[o + 2] = c[2] * light; px.data[o + 3] = 255;
    }
  }
  ctx.putImageData(px, 0, 0);
  return { bounds: { south, west, north: south + info.tileDeg, east: west + info.tileDeg }, image };
}

interface Coast { bounds: Bounds; polygons: number[][][] }

export class BaseMap {
  readonly tiles: TileImage[] = [];
  private land = new Path2D();
  private shore = new Path2D();
  private origin: { lon: number; n: number };

  constructor(readonly manifest: MapManifest) {
    const b = manifest.grids[0]!.bounds;
    this.origin = { lon: (b.west + b.east) / 2, n: northing((b.south + b.north) / 2) };
  }

  addCoast({ bounds: b, polygons }: Coast): void {
    const onEdge = (p: number, q: number, lo: number, hi: number) => p === q && (p === lo || p === hi);
    for (const poly of polygons) for (const ring of poly) {
      for (let i = 0; i < ring.length; i += 2) {
        const lon = ring[i]!, lat = ring[i + 1]!;
        const x = lon - this.origin.lon, y = this.origin.n - northing(lat);
        if (i) this.land.lineTo(x, y); else this.land.moveTo(x, y);
        // The shoreline skips the cuts made along the edge of the map.
        const j = i ? i - 2 : ring.length - 2, lon0 = ring[j]!, lat0 = ring[j + 1]!;
        if (!onEdge(lon, lon0, b.west, b.east) && !onEdge(lat, lat0, b.south, b.north)) {
          this.shore.moveTo(lon0 - this.origin.lon, this.origin.n - northing(lat0));
          this.shore.lineTo(x, y);
        }
      }
      this.land.closePath();
    }
  }

  draw(ctx: CanvasRenderingContext2D, view: View, ratio: number): void {
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.fillStyle = OUTSIDE;
    ctx.fillRect(0, 0, view.width, view.height);
    ctx.imageSmoothingQuality = 'high';
    for (const { bounds: b, image } of this.tiles) {
      const a = view.toScreen({ lat: b.north, lon: b.west }), c = view.toScreen({ lat: b.south, lon: b.east });
      if (c.x < 0 || c.y < 0 || a.x > view.width || a.y > view.height) continue;
      ctx.drawImage(image, Math.floor(a.x), Math.floor(a.y), Math.ceil(c.x) - Math.floor(a.x), Math.ceil(c.y) - Math.floor(a.y));
    }
    const s = view.scale * ratio;
    ctx.setTransform(s, 0, 0, s,
      ((this.origin.lon - view.lon) * view.scale + view.width / 2) * ratio,
      ((view.n - this.origin.n) * view.scale + view.height / 2) * ratio);
    ctx.fillStyle = LAND;
    ctx.fill(this.land, 'evenodd');
    ctx.strokeStyle = COAST;
    ctx.lineWidth = 0.9 / view.scale;
    ctx.stroke(this.shore);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }
}

async function unzip(res: Response): Promise<Uint8Array> {
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes; // some servers unzip .gz files themselves
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Loads the map listed in a manifest into the simulation's terrain and the drawn base map. */
export async function loadMap(folder: string, makeTerrain: (m: MapManifest) => GridTerrain): Promise<{ terrain: GridTerrain; base: BaseMap }> {
  const get = async (file: string) => {
    const res = await fetch(folder + file);
    if (!res.ok) throw new Error(`Map file ${file}: ${res.status}`);
    return res;
  };
  const manifest = (await (await get('manifest.json')).json()) as MapManifest;
  const terrain = makeTerrain(manifest), base = new BaseMap(manifest);
  await Promise.all([
    ...manifest.coast.map(async (f) => base.addCoast((await (await get(f)).json()) as Coast)),
    ...manifest.grids.flatMap((g) => g.tiles.map(async (t) => {
      base.tiles.push(paintTile(g, t.south, t.west, terrain.addTile(g.name, t.south, t.west, await unzip(await get(t.file)))));
    })),
  ]);
  return { terrain, base };
}
