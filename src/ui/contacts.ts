import { type LatLon, destination, distance, greatCirclePath } from '../sim/geo';
import { KNOT, NM } from '../sim/measure';
import type { Affiliation, Contact } from '../sim/picture';
import type { World } from '../sim/world';
import { drawSilhouette, drawSymbol } from './silhouette';
import type { View } from './view';

export const CONTACT_COLOUR: Record<Affiliation, string> = { hostile: '#ff5a50', neutral: '#6fdc8c', unknown: '#f2e96b' };
const CODES = { missile: 'MSL', decoy: 'DEC', warship: 'WAR', submarine: 'SUB', 'merchant ship': 'M', fighter: 'FTR', bomber: 'BMR', tanker: 'KC', 'air base': 'AB', 'early-warning aircraft': 'AEW' } as const;

/** What the commander knows it to be, in words. */
export function contactName(c: Contact, world: World): string {
  if(c.confidence!==undefined)return c.category+'? '+Math.round(c.confidence*100)+'%';
  if (c.name) return c.name;
  if (c.typeId) return world.sheet(c.typeId)?.shortName ?? c.typeId;
  return c.category ? c.category.charAt(0).toUpperCase() + c.category.slice(1) : c.domain === 'subsurface' ? 'Unknown submarine' : c.domain === 'air' ? 'Unknown aircraft' : 'Unknown ship';
}

function trace(ctx: CanvasRenderingContext2D, view: View, points: LatLon[]): void {
  ctx.beginPath();
  points.forEach((p, i) => { const { x, y } = view.toScreen(p); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
}

/** One bearing, drawn from where it was taken out to the estimate, or as far as such a sensor could hear. */
function bearingLines(ctx: CanvasRenderingContext2D, view: View, c: Contact, colour: string, strong: boolean): void {
  for (const l of c.lines) {
    const far = c.estimate ? distance(l.from, c.estimate.pos) * 1.15 : (l.method === 'radar intercept' ? 200 : 60) * NM;
    ctx.globalAlpha = (strong ? 0.9 : 0.5) * Math.max(0.25, 1 - l.age / 180);
    ctx.strokeStyle = colour; ctx.lineWidth = 1.2;
    for (const b of l.mirror === undefined ? [l.bearing] : [l.bearing, l.mirror]) {
      ctx.setLineDash(l.mirror === undefined ? [] : [3, 5]); // dashed: a towed array cannot tell left from right yet
      trace(ctx, view, greatCirclePath(l.from, destination(l.from, b, far), 40 * NM)); ctx.stroke();
    }
    if (!c.estimate) {
      const { x, y } = view.toScreen(destination(l.from, l.bearing, far * 0.5));
      ctx.font = '600 12px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineWidth = 3; ctx.strokeStyle = '#0a1721d0';
      ctx.strokeText(c.label, x, y); ctx.fillStyle = colour; ctx.fillText(c.label, x, y);
    }
  }
  ctx.setLineDash([]); ctx.globalAlpha = 1;
}

/** The commander's picture of everyone else. Positions are estimates; the ellipse says how good each one is. */
export function drawContact(ctx: CanvasRenderingContext2D, view: View, world: World, c: Contact, chosen: boolean, symbols: boolean): void {
  const colour = CONTACT_COLOUR[c.affiliation], e = c.estimate;
  if (chosen || !e) bearingLines(ctx, view, c, colour, chosen);
  if (!e) return;
  const ring: LatLon[] = [];
  for (let i = 0; i <= 48; i++) {
    const t = (i / 24) * Math.PI, x = e.a * Math.cos(t), y = e.b * Math.sin(t);
    ring.push(destination(e.pos, e.angle + (Math.atan2(y, x) * 180) / Math.PI, Math.hypot(x, y)));
  }
  trace(ctx, view, ring);
  ctx.globalAlpha = chosen ? 0.12 : 0.05; ctx.fillStyle = colour; ctx.fill();
  ctx.globalAlpha = chosen ? 1 : 0.55; ctx.strokeStyle = colour; ctx.lineWidth = chosen ? 1.6 : 1.1;
  ctx.setLineDash(e.stale || c.lost ? [5, 5] : []); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;

  const { x, y } = view.toScreen(e.pos);
  ctx.save(); ctx.translate(x, y); ctx.globalAlpha = c.lost ? 0.55 : 1;
  if (e.speed > 2 * KNOT && e.speedError < e.speed) {
    const r = (e.course * Math.PI) / 180, len = 22 + Math.min(45, e.speed / KNOT / 10 + 12);
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.sin(r) * len, -Math.cos(r) * len); ctx.strokeStyle = colour; ctx.lineWidth = 1.4; ctx.stroke();
  }
  const sheet = c.typeId ? world.sheet(c.typeId) : undefined;
  const size = sheet && !symbols ? drawSilhouette(ctx, sheet, e.course, colour, view.metresPerPixel(e.pos.lat))
    : drawSymbol(ctx, c.domain, c.affiliation, sheet?.symbol ?? (c.category ? CODES[c.category] : '?'), colour);
  const r = Math.min(size / 2, 200) + 7;
  if (chosen) { ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.setLineDash([5, 5]); ctx.strokeStyle = '#ffffffb0'; ctx.lineWidth = 1.3; ctx.stroke(); ctx.setLineDash([]); }
  const text = `${c.label}${c.category ? ` ${contactName(c, world)}` : ''}${c.lost ? ' (lost)' : ''}`;
  ctx.font = '600 12px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.strokeStyle = '#0a1721d0'; ctx.lineWidth = 3; ctx.lineJoin = 'round';
  ctx.strokeText(text, 0, r + 1); ctx.fillStyle = colour; ctx.fillText(text, 0, r + 1);
  ctx.restore();
}
