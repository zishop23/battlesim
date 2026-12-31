import { fuelToReach } from '../bases';
import type { Performance } from '../datasheet';
import { type LatLon, bearing, destination, distance, turnBetween } from '../geo';
import { FOOT, KNOT, NM, POUND, clamp } from '../measure';
import { airTurnRadius, flyGhost, holdBurn, loiterSpeed, speedLimits } from '../movement/air';
import { ARRIVAL, waterNeeded } from '../movement/surface';
import { divingWater } from '../movement/subsurface';
import type { Contact } from '../picture';
import { cannotRefuel, planRefuelling, spareFuel } from '../refuel';
import { type Terrain, firstShoal } from '../terrain';
import type { Side, Unit } from '../unit';
import { patrolTrack, searchTrack } from './track';
import { type Meeting, type Mission, type MissionSpec, type PathPoint, type TimeSpec, resolveTime } from './types';

/** What a plan may look at: the side's own units and its own plot. */
export interface PlanContext {
  time: number; hHour: number | null; side: Side; terrain: Terrain;
  unit(id: string): Unit | undefined;
  performance(u: Unit): Performance;
  contacts(): Contact[];
  /** How an aircraft now at a base will be just after taking off, refuelled. */
  airborne(u: Unit): Unit;
  /** The side's missions that are waiting or under way. */
  missions(): Mission[];
  /** Where a unit goes back to. */
  home(u: Unit): Pick<Unit, 'pos' | 'speed'> | null;
}

export type ProblemLevel = 'error' | 'bad' | 'info';
/** error: cannot be started. bad: something asked for will not happen. info: worth knowing. */
export interface Problem { level: ProblemLevel; text: string; leg?: number }

export interface PlannedLeg {
  /** Index in the path of the point this leg ends at. */
  to: number; from: LatLon; speed: number; depart: number; arrive: number; required: number | null; wait: number;
  /** Lowest fuel fraction in the group on arrival. */
  fuel: number;
  /** Fuel taken from a tanker at the point: kilograms, seconds, and the lowest fuel fraction afterwards. */
  refuel?: { kg: number; seconds: number; fuel: number };
}
export interface Plan {
  path: PathPoint[]; loopFrom: number | null; legs: PlannedLeg[];
  start: number; end: number | null; problems: Problem[]; meetings: Meeting[];
}

/** A required time counts as met within this many seconds. */
export const ON_TIME = { surface: 60, subsurface: 60, air: 15, land: 60 } as const;
/** The plan warns when a unit would get back with less than this share of its fuel. */
const RESERVE = 0.05;
/** Ships do not plan to crawl slower than this; they wait instead. */
const CRAWL = 5 * KNOT;

/** What a formation can do together. */
export interface Pack { units: Unit[]; perfs: Performance[]; air: boolean }
export const pack = (units: Unit[], performance: (u: Unit) => Performance): Pack => ({ units, perfs: units.map(performance), air: units[0]?.domain === 'air' });

const least = (p: Pack, f: (perf: Performance, u: Unit) => number) => Math.min(...p.perfs.map((x, i) => f(x, p.units[i]!)));
/** The leader leaves the others a little in hand to keep station with. */
const spare = (p: Pack) => (p.units.length > 1 ? 0.95 : 1);

export function limits(p: Pack, altitudes: number[]): { floor: number; min: number; max: number; cruise: number } {
  if (!p.air) {
    const max = least(p, (x) => x.get('maxSpeed')) * spare(p);
    return { floor: CRAWL, min: 2 * KNOT, max, cruise: Math.min(max, least(p, (x) => x.get('cruiseSpeed'))) };
  }
  let min = 0, max = Infinity;
  for (const h of altitudes) p.perfs.forEach((x, i) => { const l = speedLimits(p.units[i]!, x, h); min = Math.max(min, l.min); max = Math.min(max, l.max); });
  min *= 1.05; max *= spare(p);
  const cruise = clamp(least(p, (x) => x.get('cruiseSpeed')), min, max);
  return { floor: Math.max(min, 0.85 * cruise), min, max, cruise };
}

export const turnRadius = (p: Pack, speed: number): number => (p.air ? airTurnRadius(p.perfs[0]!, speed) : p.perfs[0]!.get('turnRadius'));

/** Metres saved on each side of a corner by turning early, counting the point as passed halfway round the turn. */
export function cornerCut(radius: number, before: LatLon, at: LatLon, after: LatLon): number {
  const turn = (Math.min(170, Math.abs(turnBetween(bearing(before, at), bearing(at, after)))) * Math.PI) / 180;
  return radius * (Math.min(3, Math.tan(turn / 2)) - turn / 2);
}

/** Seconds to cover a distance when getting from one speed to another on the way. */
function timeOver(p: Pack, dist: number, from: number, to: number): number {
  if (Math.abs(to - from) < 0.3) return dist / to;
  const x = p.perfs[0]!, slower = to < from;
  if (p.air || slower) { // a steady rate: typical for a jet, and a ship's deceleration
    const a = slower ? (p.air ? 1 : x.get('deceleration')) : 1.5, change = Math.abs(to * to - from * from) / (2 * a);
    if (change < dist) return Math.abs(to - from) / a + (dist - change) / to;
    return Math.abs(Math.sqrt(from * from + 2 * a * dist * (slower ? -1 : 1)) - from) / a;
  }
  const top = x.get('maxSpeed'); // a ship gains speed more and more slowly
  let v = from, d = 0, t = 0;
  while (v < to - 0.05 && t < 2400) {
    const step = 5 * v; if (d + step >= dist) return t + (dist - d) / Math.max(v, 0.1);
    d += step; t += 5; v = Math.min(to, v + 5 * x.get('acceleration') * Math.max(0.03, 1 - (v / top) ** 2));
  }
  return t + (dist - d) / v;
}

export interface Course { from: LatLon; speed: number; points: LatLon[]; /** The unit stops at the last point. */ stops: boolean; /** Where the path goes on to. */ beyond?: LatLon }

/** Seconds to go along a run of points at a steady speed, corners and speeding up included. */
export function runTime(p: Pack, c: Course, speed: number): number {
  const R = turnRadius(p, speed), all = [c.from, ...c.points, ...(c.beyond ? [c.beyond] : [])];
  let d = 0;
  for (let i = 1; i <= c.points.length; i++) {
    const leg = distance(all[i - 1]!, all[i]!);
    d += leg;
    if (all[i + 1]) d -= Math.min(leg, cornerCut(R, all[i - 1]!, all[i]!, all[i + 1]!)) * (i < c.points.length ? 2 : 1);
  }
  let stop = 0;
  if (c.stops && !p.air) { // eases down to a stop, and counts as there a little short of the point
    const brake = 0.9 * p.perfs[0]!.get('deceleration'), last = Math.min(speed, Math.sqrt(2 * brake * ARRIVAL)), over = (speed * speed - last * last) / (2 * brake);
    d -= ARRIVAL; stop = (speed - last) / brake - over / speed;
  }
  return timeOver(p, Math.max(1, d), c.speed, speed) + stop;
}

/** The speed that takes `seconds` for this course; how long to wait first, or how late it will be. */
export function speedFor(p: Pack, c: Course, seconds: number, lim: { min: number; max: number }): { speed: number; wait: number; late: number } {
  const quickest = runTime(p, c, lim.max), slowest = runTime(p, c, lim.min);
  if (quickest >= seconds) return { speed: lim.max, wait: 0, late: quickest - seconds };
  if (slowest <= seconds) return { speed: lim.min, wait: seconds - slowest, late: 0 };
  let lo = lim.min, hi = lim.max;
  for (let i = 0; i < 24; i++) { const v = (lo + hi) / 2; if (runTime(p, c, v) > seconds) lo = v; else hi = v; }
  return { speed: hi, wait: 0, late: 0 };
}

/** Where a contact is likely to be at a time, from the side's own plot. */
export function aimPoint(c: Contact, seconds: number): LatLon | null {
  const e = c.estimate;
  if (!e) return null;
  return e.speedError < Math.max(e.speed * 0.6, 3 * KNOT) ? destination(e.pos, e.course, e.speed * clamp(seconds, 0, 3600)) : e.pos;
}

/** Turns what was asked for into a list of points to follow. */
export function layPath(ctx: PlanContext, spec: MissionSpec, from: LatLon, air: boolean): { path: PathPoint[]; loopFrom: number | null } {
  const way: PathPoint[] = spec.route.map((p) => ({ ...p, role: 'way' }));
  const path = [...way], last = spec.route[spec.route.length - 1] ?? from;
  let loopFrom: number | null = null;
  if ((spec.kind === 'patrol' || spec.kind === 'search') && spec.area && spec.area.length >= 3) {
    const track = spec.kind === 'patrol' ? patrolTrack(spec.area, last) : searchTrack(spec.area, spec.laneSpacing ?? defaultSpacing(air), last);
    path.push(...track.map((p, i): PathPoint => ({ ...p, role: 'track', ...(i === 0 && spec.onStation ? { time: spec.onStation } : {}) })));
    if (spec.kind === 'patrol' || spec.finish) loopFrom = way.length;
  }
  if (spec.kind === 'strike' && spec.target) {
    const c = spec.target.trackId === undefined ? undefined : ctx.contacts().find((x) => x.id === spec.target!.trackId);
    path.push({ ...((c && aimPoint(c, 0)) ?? spec.target.pos), role: 'target', ...(spec.target.time ? { time: spec.target.time } : {}) });
  }
  if (spec.kind === 'tanker' && spec.station) {
    const lead = ctx.unit(spec.unitIds[0]!);
    path.push({ ...spec.station, role: 'station', altitude: spec.altitude ?? ctx.performance(lead!).tanker!.get('altitude'), ...(spec.onStation ? { time: spec.onStation } : {}) });
  }
  const end = path[path.length - 1];
  if (end && !end.time && spec.finish && (spec.kind === 'transit' || spec.kind === 'strike')) end.time = spec.finish;
  if (spec.thenReturn && loopFrom === null && spec.kind !== 'escort' && spec.kind !== 'tanker') path.push(...wayHome(spec.returnTo ?? from, air ? [] : path.filter((p) => p.role === 'way').slice(0, spec.kind === 'transit' ? -1 : undefined)));
  return { path, loopFrom };
}
export const defaultSpacing = (air: boolean): number => (air ? 40 : 15) * NM;

/** Aircraft go straight back; ships go back the way they came, which they know is deep enough. */
export const wayHome = (home: LatLon, passed: LatLon[]): PathPoint[] => [...passed.slice().reverse(), home].map((p) => ({ lat: p.lat, lon: p.lon, role: 'home' }));

export const pointName = (p: PathPoint | undefined, i: number): string =>
  p?.role === 'target' ? 'the target' : p?.role === 'home' ? 'the return point' : p?.role === 'track' ? 'the area' : p?.role === 'station' ? 'its station' : `waypoint ${i + 1}`;

const lb = (kg: number): string => `${(Math.round(kg / POUND / 100) * 100).toLocaleString('en-US')} lb`;
/** A tanker counts as being at a meeting point if it circles within this distance of it. */
const SAME_PLACE = 15 * NM;

/**
 * What a tanker will be able to give at a place and time, going by its own mission and by what others
 * have already been promised. `ignore`: units being planned again, whose old meetings do not count.
 */
function tankerOffer(ctx: PlanContext, tankerId: string, pos: LatLon, time: number, ignore: string[], say: TimeText): { why: string } | { from: number; until: number | null; spare: number; altitude: number; perf: Performance } {
  const now = ctx.unit(tankerId)!, perf = ctx.performance(now), m = ctx.missions().find((x) => x.spec.kind === 'tanker' && x.members.some((y) => y.unitId === tankerId && y.state === 'on'));
  if (!m || now.status === 'lost') return { why: `${now.name} has no tanker mission, so it will not be there: plan that first` };
  const station = m.spec.station!, off = distance(station, pos);
  if (off > SAME_PLACE) return { why: `${now.name} will be ${Math.round(off / NM)} nm away, at its own station` };
  const g = { ...(now.status === 'landed' ? ctx.airborne(now) : now) }, altitude = m.spec.altitude ?? perf.tanker!.get('altitude');
  let t = ctx.time;
  if (!m.serving) {
    const begin = Math.max(ctx.time, (m.status === 'waiting' ? resolveTime(m.spec.start, ctx.hHour) : null) ?? ctx.time), way: LatLon[] = m.status === 'waiting' ? [...m.spec.route, station] : m.path.slice(m.next);
    const dist = way.reduce((s, p, i) => s + distance(i ? way[i - 1]! : g.pos, p), 0), lim = limits(pack([g], ctx.performance), [altitude]), due = resolveTime(m.spec.onStation, ctx.hHour);
    const speed = due === null ? lim.cruise : clamp(dist / Math.max(1, due - begin), lim.floor, lim.max);
    flyGhost(g, perf, Math.max(1, dist), speed, altitude);
    t = begin + dist / speed;
    if (due !== null && due > t) { const wait = due - t; g.fuel = Math.max(0, g.fuel - holdBurn(g, perf, g.altitude, loiterSpeed(g, perf, g.altitude)) * wait); t = due; }
  }
  const booked = ctx.missions().filter((x) => !x.members.every((y) => ignore.includes(y.unitId) || y.state === 'out')).flatMap((x) => x.meetings).filter((x) => x.tankerId === tankerId).sort((a, b) => a.start - b.start);
  let from = Math.max(t, time);
  for (const b of booked) if (b.start <= from && b.end > from) from = b.end;
  circle(g, perf, from - t);
  const until = resolveTime(m.spec.finish, ctx.hHour);
  if (until !== null && from > until) return { why: `${now.name} leaves its station at ${say(until)}` };
  return { from, until, altitude, perf, spare: Math.max(0, spareFuel({ ...g, pos: station }, perf, ctx.home(now) ?? { pos: g.pos, speed: 0 }) - booked.reduce((s, b) => s + b.kg, 0)) };
}
/** Burns a tanker's fuel while it circles at its station. */
function circle(g: Unit, perf: Performance, seconds: number): void {
  for (let left = seconds; left > 0 && g.fuel > 0; left -= 300) g.fuel = Math.max(0, g.fuel - holdBurn(g, perf, g.altitude, perf.tanker!.get('speed')) * Math.min(300, left));
}

export interface TimeText { (seconds: number): string }

/** Works the whole mission through before it starts: speeds, times, fuel, and everything asked for that will not happen. */
export function makePlan(ctx: PlanContext, spec: MissionSpec, say: TimeText): Plan {
  const meetings: Meeting[] = [], problems: Problem[] = [], add = (level: ProblemLevel, text: string, leg?: number) => { problems.push({ level, text, ...(leg === undefined ? {} : { leg }) }); };
  const empty = (): Plan => ({ path: [], loopFrom: null, legs: [], start: ctx.time, end: null, problems, meetings });
  const units = [...new Set(spec.unitIds)].map((id) => ctx.unit(id)).filter((u): u is Unit => !!u && u.side === ctx.side && u.domain !== 'land' && (u.status === 'active' || u.status === 'landed') && u.fuel > 0)
    .map((u) => (u.status === 'landed' ? ctx.airborne(u) : u));
  if (!units.length) { add('error', 'Pick at least one unit.'); return empty(); }
  if (units.length < new Set(spec.unitIds).size) add('info', 'Lost units are left out.');
  if (units.some((u) => u.domain !== units[0]!.domain)) add('error', 'Only units of one kind can keep formation: ships, submarines or aircraft. Give each its own mission and time both against H-hour.');
  const numbers = [spec.speed, spec.altitude, spec.returnFuel, spec.returnDamage, spec.laneSpacing, ...[...spec.route, ...(spec.area ?? []), ...(spec.target ? [spec.target.pos] : []), ...(spec.returnTo ? [spec.returnTo] : []), ...(spec.station ? [spec.station] : [])].flatMap((p) => [p.lat, p.lon]), ...spec.route.flatMap((p) => [p.altitude, p.refuel?.upTo])];
  const times = [spec.start, spec.finish, spec.onStation, spec.target?.time, ...spec.route.map((p) => p.time)].filter((t): t is TimeSpec => !!t);
  if (numbers.some((n) => n !== undefined && !Number.isFinite(n)) || times.some((t) => !Number.isFinite('clock' in t ? t.clock : t.h)) || (spec.laneSpacing !== undefined && !(spec.laneSpacing > 0))) add('error', 'The plan has a missing or invalid number.');
  if (ctx.hHour === null && times.some((t) => 'h' in t)) add('error', 'Some times are set against H-hour, but H-hour is not set.');
  if (spec.kind === 'transit' && !spec.route.length) add('error', 'Draw the route.');
  if ((spec.kind === 'patrol' || spec.kind === 'search') && (spec.area?.length ?? 0) < 3) add('error', 'Draw the area: at least three corners.');
  if (spec.kind === 'strike' && !spec.target) add('error', 'Pick a target.');
  if (spec.kind === 'tanker' && !spec.station) add('error', 'Pick where the tanker waits.');
  if (spec.kind === 'tanker') for (const u of units) if (!ctx.performance(u).tanker) add('error', `${u.name} is not a tanker.`);
  for (const p of spec.route) if (p.refuel) for (const u of units) {
    const why = cannotRefuel(u, ctx.unit(p.refuel.tankerId), ctx.performance) ?? (p.refuel.upTo !== undefined && !(p.refuel.upTo > 0 && p.refuel.upTo <= 1) ? 'the fuel to take must be between 0 and 100%' : null);
    if (why && !problems.some((x) => x.text.startsWith(`${u.name}: `))) add('error', `${u.name}: ${why}.`);
  }
  const guarded = spec.kind === 'escort' ? ctx.unit(spec.escortId ?? '') : undefined;
  if (spec.kind === 'escort' && (!guarded || guarded.side !== ctx.side || (guarded.status !== 'active' && !(spec.escort && guarded.status==='landed')) || spec.unitIds.includes(guarded.id))) add('error', 'Pick a unit to escort that is not one of the escorts.');
  if(spec.escort){
    const e=spec.escort
    if(units[0]?.domain!=='air'||(e.mode!=='patrol'&&guarded?.domain!=='air'))add('error','Choose a protected aircraft.')
    if(![e.angle,e.distance,e.seconds??0,e.above??0].every(Number.isFinite)||e.distance<=0||(e.seconds??0)<0||(e.above??0)<0)add('error','Invalid escort spacing.')
    if(e.mode==='patrol'&&(!spec.finish||!spec.onStation||resolveTime(spec.finish,ctx.hHour)!<=resolveTime(spec.onStation,ctx.hHour)!))add('error','Choose patrol arrival and a later end.')
  }
  if (guarded?.domain === 'air' && units[0]!.domain !== 'air') add('error', 'Ships cannot escort aircraft.');
  if (problems.some((p) => p.level === 'error')) return empty();

  const p = pack(units.map((u) => ({ ...u })), ctx.performance), ghosts = p.units, lead = units[0]!;
  const start = Math.max(ctx.time, resolveTime(spec.start, ctx.hHour) ?? ctx.time), finish = resolveTime(spec.finish, ctx.hHour);
  if (resolveTime(spec.start, ctx.hHour) !== null && resolveTime(spec.start, ctx.hHour)! < ctx.time - 1) add('info', 'The start time has passed: it starts at once.');
  if (finish !== null && finish <= start) add('bad', `Finishes at ${say(finish)}, before it starts.`);
  const home = spec.returnTo ?? lead.pos, fuelShare = (i: number) => ghosts[i]!.fuel / p.perfs[i]!.get('fuelCapacity');
  const lowest = () => Math.min(...ghosts.map((_, i) => fuelShare(i)));
  const short = () => ghosts[ghosts.map((_, i) => fuelShare(i)).indexOf(lowest())]!.name;
  if (start > ctx.time) spend(p, start - ctx.time, lead.speed, true);
  const cruiseHeight = spec.altitude ?? lead.orderedAltitude;

  if (guarded) {
    const lim = limits(p, p.air ? [cruiseHeight] : []), pace = clamp(Math.max(guarded.speed, guarded.orderedSpeed), p.air ? lim.min : 0, lim.max);
    if (Math.max(guarded.speed, guarded.orderedSpeed) > lim.max) add('bad', `${guarded.name} is going faster than the escort can.`);
    const speed = p.air && guarded.speed < lim.min ? lim.cruise : pace, stay = endurance(p, speed, spec.returnFuel ?? 0, finish === null ? 48 * 3600 : Math.max(0, finish - start));
    const end = start + stay.seconds;
    if (stay.ranOut && finish !== null) add('bad', `${stay.name} reaches ${spec.returnFuel ? `${Math.round(spec.returnFuel * 100)}% fuel` : 'empty tanks'} at ${say(end)}, before the finish.`, 0);
    else if (stay.ranOut) add(spec.returnFuel ? 'info' : 'bad', `Can stay until about ${say(end)}, when ${stay.name} ${spec.returnFuel ? `is down to ${Math.round(spec.returnFuel * 100)}% fuel` : 'runs out of fuel'}.`);
    return { path: [], loopFrom: null, legs: [], start, end: stay.ranOut || finish !== null ? end : null, problems, meetings };
  }

  const { path, loopFrom } = layPath(ctx, spec, lead.pos, p.air);
  if (!path.length) { add('error', 'The area is too small.'); return empty(); }
  const legs: PlannedLeg[] = [];
  const height = (i: number) => path[i]!.altitude ?? cruiseHeight;
  const flagged = { dry: false, low: false, home: false };
  let t = start, pos = lead.pos, speed = lead.speed, turnedBack = false;

  /** Moves the ghosts along a leg and notes fuel and height trouble. False once out of fuel or sent back. */
  const travel = (to: number, v: number, seconds: number): boolean => {
    const before = lowest(), dist = distance(pos, path[to]!);
    if (p.air) {
      const goal = height(to), arrived = ghosts.map((g, i) => flyGhost(g, p.perfs[i]!, Math.max(1, v * seconds), v, goal));
      if (arrived.includes(false) && lowest() > 0) add('bad', `Cannot be at ${Math.round(goal / FOOT / 100) * 100} ft by ${pointName(path[to], to)}: only ${Math.round(ghosts[0]!.altitude / FOOT / 100) * 100} ft.`, legs.length);
    } else spend(p, seconds, v, false);
    const after = lowest(), at = (level: number) => t + seconds * clamp((before - level) / Math.max(1e-9, before - after), 0, 1);
    if (path[to]!.role !== 'home' && spec.returnFuel !== undefined && after <= spec.returnFuel && !flagged.low) {
      flagged.low = true;
      const when = at(spec.returnFuel);
      if (loopFrom !== null && to >= loopFrom && (finish === null || when < finish)) add(finish === null ? 'info' : 'bad', `${short()} turns back at about ${say(when)}, at ${Math.round(spec.returnFuel * 100)}% fuel${finish === null ? '' : ', before the finish'}.`, legs.length);
      else if (loopFrom === null || to < loopFrom) add('bad', `${short()} reaches ${Math.round(spec.returnFuel * 100)}% fuel at ${say(when)} and turns back before ${pointName(path[to], to)}.`, legs.length);
      checkReturn(destination(pos, bearing(pos, path[to]!), dist * clamp((when - t) / Math.max(1, seconds), 0, 1)), spec.returnFuel);
      turnedBack = true;
      return false;
    }
    if (after <= 0 && !flagged.dry) { flagged.dry = true; add('bad', `${short()} runs out of fuel at ${say(at(0))}, on the way to ${pointName(path[to], to)}.`, legs.length); return false; }
    // Its standing order takes an aircraft back to base in good time, unless a tanker is waiting ahead.
    if (path[to]!.role !== 'home' && !flagged.home && !path.some((x, k) => k >= to && x.refuel)) for (const [i, g] of ghosts.entries()) {
      const base = g.homeId && g.standing.returnToBase ? ctx.unit(g.homeId) : undefined;
      if (!base || g.fuel > fuelToReach({ ...g, pos: path[to]! }, base, p.perfs[i]!)) continue;
      flagged.home = true;
      add('bad', `${g.name} turns back to ${base.name} before ${pointName(path[to], to)}: it would no longer have the fuel to get home. A tanker on the way would change that.`, legs.length);
      break;
    }
    return true;
  };
  /** Would the fuel left at the turn-back point get the group home? */
  const checkReturn = (from: LatLon, share: number) => {
    const back = pack(ghosts.map((g, i) => ({ ...g, fuel: Math.max(0, share) * p.perfs[i]!.get('fuelCapacity') })), ctx.performance), lim = limits(back, back.air ? [cruiseHeight] : []);
    const d = distance(from, home);
    if (back.air) back.units.forEach((g, i) => flyGhost(g, back.perfs[i]!, Math.max(1, d), lim.cruise, cruiseHeight)); else spend(back, d / lim.cruise, lim.cruise, false);
    const left = back.units.map((g, i) => g.fuel / back.perfs[i]!.get('fuelCapacity')), least = Math.min(...left), who = back.units[left.indexOf(least)]!.name;
    if (least < RESERVE) add('bad', `Turning back at ${Math.round(share * 100)}% fuel is too late: ${who} ${least <= 0 ? 'cannot reach the return point' : `would reach the return point with only ${Math.round(least * 100)}%`}.`);
  };

  /** A tanker's time at its station: what it can give, to whom, and when it has to leave. */
  const onStation = (from: number): number => {
    const mine = new Set(spec.unitIds), homes = units.map((u) => ctx.home(u) ?? { pos: home, speed: 0 }), left = () => ghosts.map((g, i) => spareFuel({ ...g, pos }, p.perfs[i]!, homes[i]!));
    const due = ctx.missions().flatMap((m) => m.meetings.map((x) => ({ ...x, who: m.name }))).filter((x) => mine.has(x.tankerId)).sort((a, b) => a.start - b.start), until = finish ?? from + 24 * 3600;
    let at = from;
    const total = left().reduce((a, b) => a + b, 0);
    for (const x of due) {
      const i = ghosts.findIndex((g) => g.id === x.tankerId), off = distance(x.pos, pos);
      if (i < 0) continue;
      if (off > SAME_PLACE) { add('bad', `${x.who} expects ${ghosts[i]!.name} ${Math.round(off / NM)} nm from here.`); continue; }
      if (x.start < from - 60) add('bad', `${x.who} is due at ${say(x.start)}, before ${ghosts[i]!.name} is there.`);
      if (x.end > until) add('bad', `${x.who} needs ${ghosts[i]!.name} until ${say(x.end)}, after it leaves.`);
      const wait = Math.max(0, x.start - at); ghosts.forEach((g, k) => circle(g, p.perfs[k]!, wait)); at += wait;
      const can = left()[i]!;
      add(can < x.kg ? 'bad' : 'info', `${x.who} takes ${lb(x.kg)} from ${say(x.start)}${can < x.kg ? `, but only ${lb(can)} can be spared` : ''}.`);
      ghosts[i]!.fuel -= Math.min(can, x.kg); ghosts[i]!.given = (ghosts[i]!.given ?? 0) + Math.min(can, x.kg);
    }
    const leaves = () => ghosts.some((g, i) => g.fuel <= Math.max((spec.returnFuel ?? 0) * p.perfs[i]!.get('fuelCapacity'), fuelToReach({ ...g, pos }, homes[i]!, p.perfs[i]!)));
    while (at < until && !leaves()) { const dt = Math.min(300, until - at); ghosts.forEach((g, k) => circle(g, p.perfs[k]!, dt)); at += dt; }
    add('info', `Can give ${lb(total)} in all on arrival, and less the longer it circles.`);
    if (at < until - 1) add(finish === null ? 'info' : 'bad', `Has to leave for home at about ${say(at)}${finish === null ? '' : ', before the finish'}.`);
    return at;
  };

  // Each stretch up to the next required time or tanker is made at one speed.
  let i = 0, going = true;
  while (i < path.length && going) {
    let j = i;
    while (j < path.length && !path[j]!.time && !path[j]!.refuel) j++;
    const timed = !!path[j]?.time, stop = Math.min(j, path.length - 1), run = path.slice(i, stop + 1);
    const heights = p.air ? [ghosts[0]!.altitude, ...run.map((_, k) => height(i + k))] : [], lim = limits(p, heights);
    const c: Course = { from: pos, speed, points: run, stops: stop === path.length - 1 && loopFrom === null, ...(path[stop + 1] && !path[stop]!.refuel ? { beyond: path[stop + 1]! } : {}) };
    const need = timed ? resolveTime(path[stop]!.time, ctx.hHour)! : null;
    let v = clamp(spec.speed ?? lim.cruise, lim.min, lim.max), wait = 0;
    if (need !== null) {
      const s = speedFor(p, c, need - t, { min: Math.min(lim.floor, spec.speed ?? Infinity) > lim.min ? Math.min(lim.floor, spec.speed ?? Infinity) : lim.min, max: lim.max });
      v = s.speed; wait = s.wait;
      if (s.late > ON_TIME[p.air ? 'air' : 'surface']) {
        const room = need - t, asked = room > 0 ? runTime(p, { ...c, stops: false }, lim.max) * lim.max / room : Infinity;
        add('bad', `Cannot be at ${pointName(path[stop], stop)} by ${say(need)}: ${room <= 0 ? (i ? `that is before it can even reach ${pointName(path[i - 1], i - 1)}` : 'that is before it can set off') : `that needs about ${Math.round(asked / KNOT)} kn, and the most is ${Math.round(lim.max / KNOT)}`}. Earliest ${say(need + s.late)}.`, legs.length + run.length - 1);
      }
      if (wait > (p.air ? 60 : 10)) {
        add('info', `Waits ${Math.round(wait / 60)} min before setting off for ${pointName(path[stop], stop)}.`, legs.length);
        spend(p, wait, p.air ? loiterSpeed(ghosts[0]!, p.perfs[0]!, ghosts[0]!.altitude) : 0, true);
      } else wait = 0;
    }
    t += wait;
    const total = runTime(p, c, v), plain = run.reduce((s, x, k) => s + distance(k ? run[k - 1]! : pos, x), 0);
    for (let k = i; k <= stop && going; k++) {
      const seconds = (total * distance(pos, path[k]!)) / Math.max(1, plain);
      going = travel(k, v, seconds);
      legs.push({ to: k, from: pos, speed: v, depart: t, arrive: t + seconds, required: k === stop ? need : null, wait: k === i ? wait : 0, fuel: lowest() });
      t += seconds; pos = path[k]!; speed = v;
    }
    const meet = path[stop]!.refuel;
    if (meet && going) {
      const offer = tankerOffer(ctx, meet.tankerId, pos, t, units.map((u) => u.id), say), name = ctx.unit(meet.tankerId)!.name, where = pointName(path[stop], stop), leg = legs.length - 1;
      for (const [k, g] of ghosts.entries()) {
        const base = g.homeId ? ctx.unit(g.homeId) : undefined;
        if (base && g.fuel <= fuelToReach({ ...g, pos }, base, p.perfs[k]!)) { add('info', `${g.name} depends on ${name}: without it there would not be fuel to get back from ${where}.`, leg); break; }
      }
      if ('why' in offer) add('bad', `No fuel at ${where}: ${offer.why}.`, leg);
      else {
        const late = offer.from - t;
        if (late > 60) { add('info', `Waits ${Math.round(late / 60)} min at ${where} for ${name}.`, leg); spend(p, late, loiterSpeed(ghosts[0]!, p.perfs[0]!, ghosts[0]!.altitude), true); t += late; }
        const r = planRefuelling(ghosts, p.perfs, offer.perf, offer.altitude, meet.upTo ?? 1, offer.spare);
        if (r.short) add('bad', `${name} can only give ${lb(r.kg)} at ${where}, less than asked for.`, leg);
        if (lowest() <= 0) { going = false; add('bad', `${short()} runs out of fuel waiting its turn at ${name}.`, leg); }
        if (offer.until !== null && t + r.seconds > offer.until) add('bad', `${name} leaves at ${say(offer.until)}, before everyone has refuelled.`, leg);
        meetings.push({ index: stop, tankerId: meet.tankerId, pos, kg: r.kg, start: t, end: t + r.seconds });
        legs[leg]!.refuel = { kg: r.kg, seconds: r.seconds, fuel: lowest() };
        t += r.seconds; speed = offer.perf.tanker!.get('speed'); flagged.low = false;
      }
    }
    i = stop + 1;
  }
  if (spec.kind === 'tanker' && going) t = onStation(t);
  if (loopFrom !== null && going) { // round and round until told to stop, or fuel says so
    const lim = limits(p, p.air ? [cruiseHeight] : []), v = clamp(spec.speed ?? lim.cruise, lim.min, lim.max), lap = path.length - loopFrom, until = finish ?? start + 14 * 86400;
    for (let n = 0; n < 4000 && going && t < until; n++) {
      const k = loopFrom + (n % lap), seconds = distance(pos, path[k]!) / v;
      going = travel(k, v, Math.min(seconds, until - t));
      t += Math.min(seconds, until - t); pos = path[k]!;
    }
  }
  const ended = loopFrom === null || finish !== null || !going;
  if (going && !turnedBack && (spec.returnTo || spec.thenReturn) && !path.some((x) => x.role === 'home')) checkReturn(pos, lowest());
  if (!p.air) {
    const all = [lead.pos, ...path], water = Math.max(...p.perfs.map((x) => (x.sheet.domain === 'subsurface' ? divingWater(x) : waterNeeded(x))));
    const bad = all.findIndex((x, k) => k > 0 && firstShoal(ctx.terrain, all[k - 1]!, x, water) !== null);
    if (bad > 0) add('bad', `The way to ${pointName(path[bad - 1], bad - 1)} crosses land or shoal water: the ship would stop there.`, bad - 1);
  }
  return { path, loopFrom, legs, start, end: ended ? t : null, problems, meetings };
}

/** Burns fuel over a time at a steady speed; `circling` for aircraft waiting. */
function spend(p: Pack, seconds: number, speed: number, circling: boolean): void {
  p.units.forEach((g, i) => {
    const x = p.perfs[i]!;
    if (!p.air) { g.fuel = Math.max(0, g.fuel - x.at('fuelBurn', speed) * seconds); return; }
    if (!circling) { flyGhost(g, x, seconds * speed, speed, g.altitude); return; }
    const n = Math.max(1, Math.ceil(seconds / 120));
    for (let k = 0; k < n && g.fuel > 0; k++) g.fuel = Math.max(0, g.fuel - holdBurn(g, x, g.altitude, speed) * (seconds / n));
  });
}

/** How long a group can keep a speed up before one of them is down to this share of fuel. */
function endurance(p: Pack, speed: number, share: number, most: number): { seconds: number; ranOut: boolean; name: string } {
  const step = p.air ? 60 : 1800;
  for (let t = 0; t < most; t += step) {
    spend(p, step, speed, false);
    const low = p.units.find((g, i) => g.fuel / p.perfs[i]!.get('fuelCapacity') <= share);
    if (low) return { seconds: t + step, ranOut: true, name: low.name };
  }
  return { seconds: most, ranOut: false, name: '' };
}
