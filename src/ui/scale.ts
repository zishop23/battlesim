import type { DataSheet, Domain } from '../sim/datasheet';

/** Metres from side to side: a ship's beam, an aircraft's span. */
export function silhouetteWidth(sheet: DataSheet): number {
  const xs = sheet.silhouette.parts.filter((p) => p.role === 'hull').flatMap((p) => (p.half ? p.half.flatMap(([x]) => [x, -x]) : p.full!.flatMap(([x]) => (p.bothSides ? [x, -x] : [x]))));
  return Math.max(...xs) - Math.min(...xs);
}

/** Pixels long when zoomed out, for a type of the usual size: a 155 m destroyer, a 110 m submarine, a fighter. */
const USUAL: Record<Domain, [pixels: number, metres: number]> = { surface: [46, 155], subsurface: [42, 110], air: [34, 16], land: [46, 3700] };
/** Thinnest a ship or submarine is drawn, in pixels. */
const THINNEST = 8;

/**
 * Pixels per metre along and across a type's outline. Zoomed out it keeps a fixed, readable size:
 * bigger types are drawn somewhat bigger, though far less than they really are, and slim hulls are
 * widened. Once true scale is larger than that, it is drawn to true scale.
 */
export function silhouetteScale(sheet: DataSheet, metresPerPixel: number): { along: number; across: number } {
  const [pixels, usual] = USUAL[sheet.domain], length = sheet.silhouette.length, width = silhouetteWidth(sheet), real = 1 / metresPerPixel;
  // An aircraft's size is judged on length and span together, or a flying wing would come out huge.
  const measure = sheet.domain === 'air' ? Math.sqrt(length * width) : length;
  const along = Math.max(real, (pixels * (measure / usual) ** 0.3) / measure);
  return { along, across: Math.max(along, THINNEST / width) };
}
