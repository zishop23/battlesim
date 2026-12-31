#!/usr/bin/env python3
"""Builds the map files in public/map from public datasets.

  python3 -I scripts/build_map.py <source folder> <output folder>

The source folder must hold:
  ne_10m_land.geojson, ne_10m_minor_islands.geojson   Natural Earth 1:10m (public domain)
      https://github.com/nvkelso/natural-earth-vector/tree/master/geojson
  t/<x>_<y>.png   AWS Terrain Tiles, "terrarium" format, zoom 7 (sea floor: NOAA ETOPO1,
      land: USGS SRTM/GMTED2010; public domain, attribution requested)
      https://s3.amazonaws.com/elevation-tiles-prod/terrarium/7/<x>/<y>.png
Missing tiles are downloaded.

Output (the format is documented in docs/MAP_DATA.md): manifest.json, coast.json and one
gzipped grid tile per 5 x 5 degrees. To use a better depth source (GEBCO, ETOPO 2022),
replace elevation_at() and run again; nothing in the game changes.
Needs numpy and Pillow.
"""
import gzip, json, math, os, sys, urllib.request
import numpy as np
from PIL import Image

SRC, OUT = sys.argv[1], sys.argv[2]
W, S, E, N = 110, 15, 135, 35      # rounds the 112-135 E core theatre out to whole tiles
TILE, PER_DEG = 5, 60              # 5-degree tiles, 1 arc-minute cells
Z = 7

def tile_pixels(x, y, cache={}):
    if (x, y) not in cache:
        path = f"{SRC}/t/{x}_{y}.png"
        if not os.path.exists(path):
            os.makedirs(f"{SRC}/t", exist_ok=True)
            urllib.request.urlretrieve(
                f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{Z}/{x}/{y}.png", path)
        a = np.asarray(Image.open(path).convert("RGB")).astype(np.float64)
        cache[(x, y)] = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
    return cache[(x, y)]

def elevation_at(lon, lat):
    """Metres above sea level (negative = depth), bilinear."""
    n = 256 * 2 ** Z
    px = (lon + 180) / 360 * n - 0.5
    py = (1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * n - 0.5
    x0, y0 = np.floor(px).astype(int), np.floor(py).astype(int)
    fx, fy = px - x0, py - y0
    def g(x, y):
        out = np.empty(x.shape)
        tx, ty = x // 256, y // 256
        for a in np.unique(tx):
            for b in np.unique(ty):
                m = (tx == a) & (ty == b)
                if m.any():
                    out[m] = tile_pixels(int(a), int(b))[y[m] % 256, x[m] % 256]
        return out
    return ((g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy)
            + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy)

def clip(ring):
    """Sutherland-Hodgman clip of a closed ring to the box."""
    pts = ring[:-1] if ring[0] == ring[-1] else ring
    for axis, lim, keep_less in ((0, W, 0), (0, E, 1), (1, S, 0), (1, N, 1)):
        inside = lambda p: p[axis] <= lim if keep_less else p[axis] >= lim
        out = []
        for i, b in enumerate(pts):
            a = pts[i - 1]
            if inside(a) != inside(b):
                t = (lim - a[axis]) / (b[axis] - a[axis])
                q = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]
                q[axis] = lim
                out.append(q)
            if inside(b):
                out.append(b)
        pts = out
        if not pts:
            return []
    return pts

def main():
    os.makedirs(OUT, exist_ok=True)
    polys = []
    for name in ("ne_10m_land", "ne_10m_minor_islands"):
        for f in json.load(open(f"{SRC}/{name}.geojson"))["features"]:
            g = f["geometry"]
            for poly in ([g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]):
                rings = [r for r in (clip([[p[0], p[1]] for p in ring]) for ring in poly) if len(r) > 2]
                if rings:
                    polys.append([[round(c, 4) for p in r for c in p] for r in rings])
    bounds = {"west": W, "south": S, "east": E, "north": N}
    json.dump({"bounds": bounds, "polygons": polys}, open(f"{OUT}/coast.json", "w"), separators=(",", ":"))

    n = TILE * PER_DEG
    tiles = []
    for lat0 in range(S, N, TILE):
        for lon0 in range(W, E, TILE):
            # n+1 samples a side: neighbouring tiles share their edge, so sampling never needs two tiles.
            lon = lon0 + np.arange(n + 1) / PER_DEG
            lat = lat0 + TILE - np.arange(n + 1) / PER_DEG   # rows run north to south
            LON, LAT = np.meshgrid(lon, lat)
            e = np.clip(np.rint(elevation_at(LON, LAT)), -32767, 32767).astype(np.int32)
            d = e.copy(); d[:, 1:] -= e[:, :-1]              # difference along rows: compresses better
            name = f"grid_{lat0}_{lon0}.bin.gz"
            with open(f"{OUT}/{name}", "wb") as fh:
                fh.write(gzip.compress(d.astype("<i2").tobytes(), 9, mtime=0))
            tiles.append({"south": lat0, "west": lon0, "file": name})
    json.dump({
        "coast": ["coast.json"],
        "grids": [{"name": "core", "bounds": bounds, "tileDeg": TILE, "cellsPerDeg": PER_DEG, "tiles": tiles}],
        "credits": ["Coastlines: Natural Earth 1:10m (public domain)",
                    "Sea floor: NOAA ETOPO1 (public domain)",
                    "Land: USGS SRTM and GMTED2010 (public domain)",
                    "Grids via Mapzen/AWS Terrain Tiles"]}, open(f"{OUT}/manifest.json", "w"), indent=1)
    print(len(polys), "land polygons", sum(len(r) for p in polys for r in p) // 2, "points")

main()
