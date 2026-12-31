import { type LatLon, destination, greatCirclePath } from '../sim/geo';
import { KNOT, NM } from '../sim/measure';
import { divingWater } from '../sim/movement/subsurface';
import { waterNeeded } from '../sim/movement/surface';
import { firstShoal } from '../sim/terrain';
import type { Contact } from '../sim/picture';
import type { Unit } from '../sim/unit';
import type { World } from '../sim/world';
import places from '../../data/places.json';
import { drawContact } from './contacts';
import { drawSilhouette, drawSymbol } from './silhouette';
import { drawTruth } from './truth';
import type { Planner } from './planner';
import { resolveTime } from '../sim/missions/types';
import { formatTime } from './format';
import type { View } from './view';

const FRIEND = '#5cc8ff', ROUTE = '#ffc14d', DANGER = '#ff5f6d', GRID = '#b9d3e020', INK = '#c9d8e0';

export interface OverlayState {
  world: World; view: View; units: Unit[]; selected: string | null; symbols: boolean;
  contacts: Contact[]; contact: number | null;
  /** The player's side when the testing-only truth view is on. */
  truthBeside: string | null;
  /** Seconds since the last simulation step. */
  since: number;
  /** Route being plotted, and where the cursor is. */
  plot: LatLon[] | null; cursor: LatLon | null;
  planner: Planner;
}

/** Where a unit is right now, between simulation steps. */
export const shownPosition = (u: Unit, since: number): LatLon =>
  since > 0 && u.speed > 0 && u.status === 'active' ? destination(u.pos, u.course, u.speed * since) : u.pos;

const GRID_STEPS = [10, 5, 2, 1, 1 / 2, 1 / 6, 1 / 12, 1 / 30, 1 / 60, 1 / 120, 1 / 300, 1 / 600, 1 / 1800, 1 / 3600];

export function drawOverlay(ctx: CanvasRenderingContext2D, s: OverlayState, ratio: number): void {
  const { view } = s;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, view.width, view.height);
  drawGrid(ctx, view);
  drawPlaces(ctx, view);
  for (const u of s.units) if (u.nav.kind === 'route') drawUnitRoute(ctx, s, u);
  for (const c of s.contacts) if (c.id !== s.contact) drawContact(ctx, view, s.world, c, false, s.symbols);
  if (s.truthBeside !== null) drawTruth(ctx, view, s.world, s.truthBeside);
  drawMissionArea(ctx, s);
  if (s.plot) drawPlot(ctx, s);
  if (s.planner.draft) drawDraft(ctx, s);
  for (const u of s.units) if (u.id !== s.selected && u.status !== 'landed') drawUnit(ctx, s, u);
  const sel = s.units.find((u) => u.id === s.selected);
  if (sel && sel.status !== 'landed') drawUnit(ctx, s, sel);
  const c = s.contacts.find((x) => x.id === s.contact);
  if (c) drawContact(ctx, view, s.world, c, true, s.symbols);
  ctx.save();
  for(const d of s.world.strikes.state.drones){
    if(d.side!==s.units[0]?.side)continue;
    const {x,y}=view.toScreen(d.pos);
    ctx.strokeStyle=ctx.fillStyle='#9ce1df';
    ctx.strokeRect(x-3,y-3,6,6);ctx.fillText('Echo',x+6,y);
  }
  for (const r of s.world.combat.state.rounds) {
    if (r.side !== s.units[0]?.side) continue;
    const { x, y } = view.toScreen(r.pos);
    ctx.fillStyle = '#ffcd74';
    ctx.translate(x, y); ctx.rotate(r.course * Math.PI / 180);
    ctx.fillRect(-1, -5, 2, 9); ctx.fillRect(-2, -3, 4, 2);
    ctx.rotate(-r.course * Math.PI / 180); ctx.translate(-x, -y);
  }
  ctx.restore();
  drawScaleBar(ctx, view);
}

function label(value: number, step: number, pos: string, neg: string): string {
  const secs = Math.round(Math.abs(value) * 3600), d = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), sec = secs % 60;
  return `${d}°${step < 1 ? `${String(m).padStart(2, '0')}′` : ''}${step < 1 / 60 ? `${String(sec).padStart(2, '0')}″` : ''}${value < 0 ? neg : pos}`;
}

function drawGrid(ctx: CanvasRenderingContext2D, view: View): void {
  const step = GRID_STEPS.findLast((g) => g * view.scale >= 95) ?? 10;
  const nw = view.toMap({ x: 0, y: 0 }), se = view.toMap({ x: view.width, y: view.height });
  ctx.strokeStyle = GRID; ctx.lineWidth = 1; ctx.fillStyle = '#a9c0cc'; ctx.font = '11px system-ui';
  ctx.beginPath();
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (let i = Math.ceil(nw.lon / step); i * step <= se.lon; i++) {
    const x = Math.round(view.toScreen({ lat: 0, lon: i * step }).x) + 0.5;
    ctx.moveTo(x, 0); ctx.lineTo(x, view.height);
    if (x > 60) ctx.fillText(label(i * step, step, 'E', 'W'), x, 5);
  }
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  for (let i = Math.ceil(se.lat / step); i * step <= nw.lat; i++) {
    const y = Math.round(view.toScreen({ lat: i * step, lon: 0 }).y) + 0.5;
    ctx.moveTo(0, y); ctx.lineTo(view.width, y);
    if (y > 20 && y < view.height - 70) ctx.fillText(label(i * step, step, 'N', 'S'), 5, y - 8);
  }
  ctx.stroke();
}

function drawPlaces(ctx: CanvasRenderingContext2D, view: View): void {
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  for (const p of places) {
    if (view.scale < p.minScale) continue;
    const { x, y } = view.toScreen(p);
    if (x < -80 || y < 0 || x > view.width || y > view.height) continue;
    ctx.font = p.kind === 'sea' ? 'italic 12px system-ui' : '12px system-ui';
    ctx.fillStyle = p.kind === 'sea' ? '#93b4c4' : '#dfe4d8';
    if (p.kind === 'sea') { ctx.textAlign = 'center'; ctx.fillText(p.name, x, y); ctx.textAlign = 'left'; continue; }
    ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
    ctx.strokeStyle = '#1a2620b0'; ctx.lineWidth = 3; ctx.lineJoin = 'round';
    ctx.strokeText(p.name, x + 6, y); ctx.fillText(p.name, x + 6, y);
  }
}

const NICE = [5, 10, 20, 50, 100, 200].map((m) => m / NM).concat(0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500);

function drawScaleBar(ctx: CanvasRenderingContext2D, view: View): void {
  const mid = view.toMap({ x: 0, y: view.height / 2 }).lat; // Mercator stretches with latitude: true at the middle of the screen
  const perNm = NM / view.metresPerPixel(mid), nm = NICE.findLast((v) => v * perNm <= 170) ?? NICE[0]!;
  const w = nm * perNm, x = 16, y = view.height - 44;
  ctx.strokeStyle = INK; ctx.fillStyle = INK; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(x, y - 5); ctx.lineTo(x, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y - 5); ctx.stroke();
  ctx.font = '12px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
  ctx.fillText(nm < 0.15 ? `${Math.round(nm * NM)} m` : `${nm} nm`, x + 4, y - 4);
}

function leg(ctx: CanvasRenderingContext2D, view: View, a: LatLon, b: LatLon): void {
  greatCirclePath(a, b, 40 * NM).forEach((p, i) => { const { x, y } = view.toScreen(p); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
}

function drawLegs(ctx: CanvasRenderingContext2D, view: View, points: LatLon[], bad: (i: number) => boolean, dash: number[]): void {
  ctx.setLineDash(dash); ctx.lineWidth = 1.6;
  for (let i = 1; i < points.length; i++) {
    ctx.beginPath(); ctx.strokeStyle = bad(i) ? DANGER : ROUTE; leg(ctx, view, points[i - 1]!, points[i]!); ctx.stroke();
  }
  ctx.setLineDash([]);
}

function waypoint(ctx: CanvasRenderingContext2D, view: View, p: LatLon, n: number | string): void {
  const { x, y } = view.toScreen(p);
  ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fillStyle = '#0d1b26'; ctx.fill();
  ctx.strokeStyle = ROUTE; ctx.lineWidth = 1.6; ctx.stroke();
  ctx.fillStyle = ROUTE; ctx.font = '11px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
  ctx.fillText(String(n), x + 6, y - 3);
}

// Checking a leg for land walks the depth grid, so the answers are remembered.
const legCache = new Map<string, boolean>();
function crossesShoal(s: OverlayState, u: Unit, a: LatLon, b: LatLon): boolean {
  if (u.domain === 'air' || u.domain === 'land') return false;
  const key = [a.lat, a.lon, b.lat, b.lon].map((n) => n.toFixed(5)).join();
  let hit = legCache.get(key);
  if (hit === undefined) {
    if (legCache.size > 500) legCache.clear();
    legCache.set(key, hit = firstShoal(s.world.terrain, a, b, (u.domain === 'surface' ? waterNeeded : divingWater)(s.world.performance(u))) !== null);
  }
  return hit;
}

function drawUnitRoute(ctx: CanvasRenderingContext2D, s: OverlayState, u: Unit): void {
  if (u.nav.kind !== 'route') return;
  const left = u.nav.points.slice(u.nav.next), first = u.nav.next;
  ctx.globalAlpha = u.id === s.selected ? 1 : 0.45;
  drawLegs(ctx, s.view, [shownPosition(u, s.since), ...left], (i) => i > 1 && crossesShoal(s, u, left[i - 2]!, left[i - 1]!), [7, 5]);
  const at = s.world.missions.of(u.id)?.mission, led = at && at.status === 'running' && s.world.missions.leader(at)?.unit === u && at.path.length === u.nav.points.length ? at : null;
  left.forEach((p, i) => {
    const t = led ? resolveTime(led.path[first + i]!.time, s.world.missions.hHour[u.side] ?? null) : null;
    waypoint(ctx, s.view, p, `${first + i + 1}${t === null ? '' : `  ${formatTime(s.world.startMs + t * 1000, false)}`}`);
  });
  ctx.globalAlpha = 1;
}

function outline(ctx: CanvasRenderingContext2D, view: View, area: LatLon[], colour: string): void {
  if (!area.length) return;
  ctx.beginPath(); area.forEach((p, i) => { const { x, y } = view.toScreen(p); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); ctx.closePath();
  ctx.fillStyle = `${colour}18`; ctx.fill(); ctx.strokeStyle = colour; ctx.lineWidth = 1.3; ctx.stroke();
}

/** The area the selected unit is patrolling or searching. */
function drawMissionArea(ctx: CanvasRenderingContext2D, s: OverlayState): void {
  const m = s.selected ? s.world.missions.of(s.selected)?.mission : undefined;
  if (m?.spec.area && !s.planner.draft) outline(ctx, s.view, m.spec.area, ROUTE);
}

/** The mission being planned: the area, and the track the simulation worked out, with its times. */
function drawDraft(ctx: CanvasRenderingContext2D, s: OverlayState): void {
  const d = s.planner.draft!, plan = s.planner.plan, lead = s.units.find((u) => u.id === d.unitIds[0]);
  if (d.kind === 'patrol' || d.kind === 'search') outline(ctx, s.view, d.area, ROUTE);
  if (!lead) return;
  const from = shownPosition(lead, s.since), path: LatLon[] = plan?.path.length ? plan.path : d.kind === 'escort' ? [] : d.route, all = [from, ...path];
  drawLegs(ctx, s.view, all, (i) => crossesShoal(s, lead, all[i - 1]!, all[i]!) || !!plan?.problems.some((p) => p.level === 'bad' && p.leg === i - 1), []);
  if (plan && plan.loopFrom !== null && path.length) drawLegs(ctx, s.view, [path[path.length - 1]!, path[plan.loopFrom]!], () => false, [7, 5]);
  path.forEach((p, i) => {
    const leg = plan?.legs.find((l) => l.to === i), role = plan?.path[i]?.role, fuel = plan?.path[i]?.refuel ? ' refuel' : '', home = role === 'home';
    waypoint(ctx, s.view, p, `${home ? 'back' : role === 'station' ? 'station' : i + 1}${fuel}${leg ? `  ${formatTime(s.world.startMs + Math.round(leg.arrive / 60) * 60e3, false)}` : ''}`);
  });
  const guarded = d.kind === 'escort' ? s.units.find((u) => u.id === d.escortId) : undefined;
  if (guarded) drawLegs(ctx, s.view, [from, shownPosition(guarded, s.since)], () => false, [2, 4]);
  if (s.cursor && s.planner.drawing === 'route') drawLegs(ctx, s.view, [d.route[d.route.length - 1] ?? from, s.cursor], () => false, [2, 4]);
  if (d.kind === 'tanker' && d.station && !plan?.path.length) waypoint(ctx, s.view, d.station, 'station');
  if (s.cursor && s.planner.drawing === 'area' && d.area.length) drawLegs(ctx, s.view, [d.area[d.area.length - 1]!, s.cursor, d.area[0]!], () => false, [2, 4]);
}

function drawPlot(ctx: CanvasRenderingContext2D, s: OverlayState): void {
  const u = s.units.find((x) => x.id === s.selected);
  if (!u || !s.plot) return;
  const from = shownPosition(u, s.since), fixed = [from, ...s.plot];
  drawLegs(ctx, s.view, fixed, (i) => crossesShoal(s, u, fixed[i - 1]!, fixed[i]!), []);
  if (s.cursor) drawLegs(ctx, s.view, [fixed[fixed.length - 1]!, s.cursor], () => crossesShoal(s, u, fixed[fixed.length - 1]!, s.cursor!), [2, 4]);
  s.plot.forEach((p, i) => waypoint(ctx, s.view, p, i + 1));
}

function drawUnit(ctx: CanvasRenderingContext2D, s: OverlayState, u: Unit): void {
  const pos = shownPosition(u, s.since), { x, y } = s.view.toScreen(pos), sheet = s.world.performance(u).sheet;
  const colour = u.status === 'lost' ? '#8a949b' : FRIEND;
  ctx.save();
  ctx.translate(x, y);
  if (u.speed > 0) { // heading line: longer when faster
    const r = (u.course * Math.PI) / 180, len = 30 + Math.min(45, u.speed / KNOT / 10 + 12);
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.sin(r) * len, -Math.cos(r) * len);
    ctx.strokeStyle = colour; ctx.lineWidth = 1.4; ctx.stroke();
  }
  const size = s.symbols ? drawSymbol(ctx, sheet.domain, 'friend', sheet.symbol, colour) : drawSilhouette(ctx, sheet, u.course, colour, s.view.metresPerPixel(pos.lat));
  if (u.status === 'lost') {
    ctx.beginPath(); ctx.moveTo(-10, -10); ctx.lineTo(10, 10); ctx.moveTo(10, -10); ctx.lineTo(-10, 10);
    ctx.strokeStyle = DANGER; ctx.lineWidth = 2.5; ctx.stroke();
  }
  const r = size / 2 + 7;
  if (u.id === s.selected) {
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.setLineDash([5, 5]); ctx.strokeStyle = '#ffffffb0'; ctx.lineWidth = 1.3; ctx.stroke(); ctx.setLineDash([]);
  }
  ctx.font = '600 12px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.strokeStyle = '#0a1721d0'; ctx.lineWidth = 3; ctx.lineJoin = 'round';
  ctx.strokeText(u.name, 0, r + 3); ctx.fillStyle = colour; ctx.fillText(u.name, 0, r + 3);
  ctx.restore();
}
