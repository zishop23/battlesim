import type { DataSheet, Domain } from '../sim/datasheet';
import type { Affiliation } from '../sim/picture';
import { silhouetteScale, silhouetteWidth } from './scale';

interface Outline { hull: Path2D; raised: Path2D; detail: Path2D; /** Metres from side to side. */ width: number }
const outlines = new Map<string, Outline>();

function outline(sheet: DataSheet): Outline {
  let p = outlines.get(sheet.id);
  if (p) return p;
  p = { hull: new Path2D(), raised: new Path2D(), detail: new Path2D(), width: silhouetteWidth(sheet) };
  const add = (path: Path2D, pts: [number, number][]) => {
    pts.forEach(([x, y], i) => (i ? path.lineTo(x, -y) : path.moveTo(x, -y))); // screen y runs down
    path.closePath();
  };
  const flip = (pts: [number, number][]) => pts.map(([x, y]) => [-x, y] as [number, number]);
  for (const part of sheet.silhouette.parts) {
    if (part.half) add(p[part.role], [...part.half, ...flip(part.half).reverse()]);
    if (part.full) { add(p[part.role], part.full); if (part.bothSides) add(p[part.role], flip(part.full)); }
  }
  outlines.set(sheet.id, p);
  return p;
}

/** Draws a type's top-down outline at the context's origin, pointing along its heading. Returns its largest measure in pixels. */
export function drawSilhouette(ctx: CanvasRenderingContext2D, sheet: DataSheet, heading: number, colour: string, metresPerPixel: number): number {
  const { hull, raised, detail, width } = outline(sheet), { along, across } = silhouetteScale(sheet, metresPerPixel);
  const size = along * sheet.silhouette.length;
  ctx.save();
  ctx.rotate((heading * Math.PI) / 180);
  // Paths are scaled rather than the canvas, so lines stay the same width on a stretched outline.
  const scaled = (path: Path2D) => { const p = new Path2D(); p.addPath(path, new DOMMatrix([across, 0, 0, along, 0, 0])); return p; };
  const stroke = (path: Path2D, style: string, w: number) => { ctx.strokeStyle = style; ctx.lineWidth = w; ctx.stroke(path); };
  const body = scaled(hull), land = sheet.domain === 'land';
  ctx.lineJoin = 'round';
  stroke(body, '#06121c', land ? 5 : 3);
  if (land) stroke(body, colour, 1.6); // a runway is far too narrow to see otherwise
  ctx.fillStyle = colour; ctx.fill(body);
  ctx.fillStyle = '#06121cb0'; ctx.fill(scaled(raised));
  // Hatches and launchers only blur a ship drawn small.
  if (sheet.domain === 'air' || size > 110) stroke(scaled(detail), '#06121ccc', Math.min(0.9, size / 60));
  ctx.restore();
  return Math.max(size, across * width);
}

const FRAME = 13;
/**
 * Standard military map symbols (APP-6 and MIL-STD-2525): the frame's shape says whose it is, an open
 * foot means aircraft, an open top means submarine, and a bar on top means a fixed place.
 */
export function drawSymbol(ctx: CanvasRenderingContext2D, domain: Domain, who: 'friend' | Affiliation, code: string, colour: string): number {
  const r = FRAME, below = domain === 'subsurface', open = domain === 'air' || below;
  ctx.save();
  ctx.beginPath();
  // Drawn as an aircraft's frame, open at the foot; a submarine's is the same upside down.
  if (below) ctx.scale(1, -1);
  if (who === 'friend') {
    if (open) { ctx.moveTo(-r, r * 0.85); ctx.lineTo(-r, 0); ctx.arc(0, 0, r, Math.PI, 0); ctx.lineTo(r, r * 0.85); }
    else if (domain === 'land') ctx.rect(-r * 1.3, -r * 0.85, r * 2.6, r * 1.7);
    else ctx.arc(0, 0, r + 1, 0, Math.PI * 2);
  } else if (who === 'hostile') {
    if (open) { ctx.moveTo(-r, r * 0.85); ctx.lineTo(-r, 0); ctx.lineTo(0, -r * 1.15); ctx.lineTo(r, 0); ctx.lineTo(r, r * 0.85); }
    else { const d = r * 1.3; ctx.moveTo(0, -d); ctx.lineTo(d, 0); ctx.lineTo(0, d); ctx.lineTo(-d, 0); ctx.closePath(); }
  } else if (who === 'neutral') {
    ctx.moveTo(-r, r); ctx.lineTo(-r, -r); ctx.lineTo(r, -r); ctx.lineTo(r, r); if (!open) ctx.closePath();
  } else if (open) { ctx.moveTo(-7, 9); ctx.arc(-7, 1, 7, Math.PI / 2, Math.PI * 1.5); ctx.arc(0, -6, 7, Math.PI, 0); ctx.arc(7, 1, 7, -Math.PI / 2, Math.PI / 2); }
  else { ctx.arc(0, -7, 7, Math.PI, 0); ctx.arc(7, 0, 7, -Math.PI / 2, Math.PI / 2); ctx.arc(0, 7, 7, 0, Math.PI); ctx.arc(-7, 0, 7, Math.PI / 2, Math.PI * 1.5); ctx.closePath(); }
  ctx.fillStyle = '#0b1b28cc'; ctx.fill(); ctx.strokeStyle = colour; ctx.lineWidth = 2; ctx.stroke();
  ctx.restore();
  ctx.fillStyle = colour;
  if (domain === 'land') ctx.fillRect(-7, -r * (who === 'hostile' ? 1.3 : who === 'unknown' ? 1.08 : who === 'neutral' ? 1 : 0.85) - 4, 14, 4);
  ctx.font = `600 ${code.length > 2 ? 9 : 11}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(code, 0, 1);
  return 30;
}
