import { EARTH_RADIUS, type LatLon } from '../sim/geo';
import { clamp } from '../sim/measure';
import type { Bounds } from '../sim/terrain';

const D = 180 / Math.PI;
/** Mercator northing in degrees, so one unit is one degree of longitude both ways. */
export const northing = (lat: number): number => Math.asinh(Math.tan(clamp(lat, -85, 85) / D)) * D;
export const latitude = (n: number): number => Math.atan(Math.sinh(n / D)) * D;

export interface Point { x: number; y: number }

/**
 * Mercator view of the map. Mercator keeps every angle true, so headings and bearings read
 * correctly anywhere on the screen, as on a naval chart; distances never come from it.
 */
export class View {
  width = 1; height = 1;
  lon = 122.5; n = northing(25);
  /** Pixels per degree of longitude. */
  scale = 30;

  constructor(readonly bounds: Bounds) {}

  toScreen(p: LatLon): Point {
    return { x: (p.lon - this.lon) * this.scale + this.width / 2, y: (this.n - northing(p.lat)) * this.scale + this.height / 2 };
  }
  toMap(s: Point): LatLon {
    return { lon: this.lon + (s.x - this.width / 2) / this.scale, lat: latitude(this.n - (s.y - this.height / 2) / this.scale) };
  }
  metresPerPixel(lat: number): number { return (EARTH_RADIUS * Math.cos(lat / D)) / D / this.scale; }

  private get fitScale(): number {
    const b = this.bounds;
    return Math.min(this.width / (b.east - b.west), this.height / (northing(b.north) - northing(b.south)));
  }
  fit(): void {
    const b = this.bounds;
    this.scale = this.fitScale;
    this.lon = (b.west + b.east) / 2;
    this.n = (northing(b.north) + northing(b.south)) / 2;
  }
  centre(p: LatLon): void { this.lon = p.lon; this.n = northing(p.lat); this.keepInside(); }
  pan(dx: number, dy: number): void { this.lon -= dx / this.scale; this.n += dy / this.scale; this.keepInside(); }
  zoom(factor: number, at: Point): void {
    const old = this.scale;
    this.scale = clamp(old * factor, this.fitScale * 0.8, 250000); // about 0.4 m per pixel at the closest
    const k = 1 / old - 1 / this.scale;
    this.lon += (at.x - this.width / 2) * k;
    this.n -= (at.y - this.height / 2) * k;
    this.keepInside();
  }
  private keepInside(): void {
    const b = this.bounds;
    this.lon = clamp(this.lon, b.west, b.east);
    this.n = clamp(this.n, northing(b.south), northing(b.north));
  }
}
