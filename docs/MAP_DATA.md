# Map data

The game reads `public/map/manifest.json` and loads whatever it lists. Swapping in better data means replacing these files; no code changes.

## Sources in use

| Data | Source | Licence |
| --- | --- | --- |
| Coastlines and islands | [Natural Earth](https://www.naturalearthdata.com/) 1:10m land and minor islands | Public domain |
| Sea floor | NOAA ETOPO1, 1 arc-minute | Public domain; credit NOAA |
| Land height | USGS SRTM and GMTED2010 | Public domain; credit USGS |

The heights were taken from the [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) copy (zoom 7). The credits are shown on the map. ETOPO1 is not for navigation, and its depths near coasts can be tens of metres out.

## Format

- `manifest.json`: `coast` (list of coast files), `grids` (finest first) and `credits`. The later rings of the map are further entries in `grids`: each has its own `bounds`, `tileDeg` (tile size in degrees) and `cellsPerDeg` (60 = 1 arc-minute). The first grid's bounds set the map view.
- Coast file: `bounds` and `polygons`; each polygon is a list of rings (outline, then holes), each ring a flat list `lon, lat, lon, lat...`.
- Grid tile (`.bin.gz`): gzipped little-endian 16-bit integers, `tileDeg × cellsPerDeg + 1` samples a side, rows from north to south, columns west to east. Values are metres above sea level (sea floor negative), stored as the difference from the previous sample in the row.

## Rebuilding

    python3 -I scripts/build_map.py <folder with the Natural Earth files> public/map

Needs Python with numpy and Pillow. The script's header lists the files; it downloads the height tiles itself.

## Possible upgrades

- **[GEBCO grid](https://www.gebco.net/)**, 15 arc-seconds, public domain with credit: four times finer sea floor, worth having near the strait before sonar matters.
- **[ETOPO 2022](https://www.ncei.noaa.gov/products/etopo-global-relief-model)**, 15 arc-seconds, public domain: the successor to ETOPO1.
- **[GSHHG](https://www.soest.hawaii.edu/pwessel/gshhg/)** full resolution, LGPL: finer coastlines.
