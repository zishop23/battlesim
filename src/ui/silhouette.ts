import type { DataSheet, Domain } from '../sim/datasheet';

const paths = new Map<string, { hull: Path2D; detail: Path2D }>();

function outline(sheet: DataSheet): { hull: Path2D; detail: Path2D } {
  let p = paths.get(sheet.id);
  if (p) return p;
  p = { hull: new Path2D(), detail: new Path2D() };
  const add = (path: Path2D, pts: [number, number][]) => {
    pts.forEach(([x, y], i) => (i ? path.lineTo(x, -y) : path.moveTo(x, -y))); // screen y runs down
    path.closePath();
  };
  const flip = (pts: [number, number][]) => pts.map(([x, y]) => [-x, y] as [number, number]);
  for (const part of sheet.silhouette.parts) {
    if (part.half) add(p[part.role], [...part.half, ...flip(part.half).reverse()]);
    if (part.full) { add(p[part.role], part.full); if (part.bothSides) add(p[part.role], flip(part.full)); }
  }
  paths.set(sheet.id, p);
  return p;
}

const READABLE: Record<Domain, number> = { surface: 46, air: 32 }; // pixels long when zoomed out

/** Draws a type's top-down outline at the context's origin: readable size zoomed out, true size once that is bigger. */
export function drawSilhouette(ctx: CanvasRenderingContext2D, sheet: DataSheet, heading: number, colour: string, metresPerPixel: number): number {
  const real = sheet.silhouette.length / metresPerPixel, size = Math.max(READABLE[sheet.domain], real);
  const k = size / sheet.silhouette.length, { hull, detail } = outline(sheet);
  ctx.save();
  ctx.rotate((heading * Math.PI) / 180);
  ctx.scale(k, k);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#06121c'; ctx.lineWidth = 3 / k; ctx.stroke(hull);
  ctx.fillStyle = colour; ctx.fill(hull);
  ctx.strokeStyle = '#06121ccc'; ctx.lineWidth = Math.min(0.9, size / 60) / k; ctx.stroke(detail);
  ctx.restore();
  return size;
}

/** Standard military map symbol (friendly frames; other sides' frames come with step 2's contacts). */
export function drawSymbol(ctx: CanvasRenderingContext2D, sheet: DataSheet, colour: string): number {
  ctx.beginPath();
  if (sheet.domain === 'air') { ctx.moveTo(-13, 11); ctx.lineTo(-13, 0); ctx.arc(0, 0, 13, Math.PI, 0); ctx.lineTo(13, 11); }
  else ctx.arc(0, 0, 14, 0, Math.PI * 2);
  ctx.fillStyle = '#0b1b28cc'; ctx.fill();
  ctx.strokeStyle = colour; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = colour; ctx.font = '600 11px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(sheet.symbol, 0, 1);
  return 30;
}
