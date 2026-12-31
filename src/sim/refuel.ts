import { fuelToReach } from './bases';
import type { Performance, RefuelMethod } from './datasheet';
import type { EventKind, Level } from './events';
import { type LatLon, bearing, destination, distance, wrap360 } from './geo';
import { KNOT, NM, clamp } from './measure';
import { holdBurn, speedLimits } from './movement/air';
import type { Unit } from './unit';

export interface RefuelContext {
  time: number; units: Unit[];
  unit(id: string): Unit | undefined;
  performance(u: Unit): Performance;
  emit(kind: EventKind, u: Unit, text: string, level?: Level): void;
  /** On a mission, which sums up for its aircraft. */
  onMission(u: Unit): boolean;
  /** Where a unit goes back to: its base, or where its mission began. */
  home(u: Unit): Pick<Unit, 'pos' | 'speed'> | null;
}

/** An aircraft goes to its tanker from this far; from farther off it waits where it is for the tanker to come. */
export const JOIN_RANGE = 50 * NM;
/** Beside the tanker, close enough to be called in; and behind it, close enough to be hooked up. */
const BESIDE = 1.2 * NM, HOOKED = 300;
/** A tanker with no way home worked out keeps this share of its fuel. */
const KEEP = 0.1;

/** Why this aircraft cannot refuel from that one, whatever the distance; null if it can. */
export function cannotRefuel(u: Unit, tanker: Unit | undefined, performance: (u: Unit) => Performance): string | null {
  if (!tanker || tanker.side !== u.side || tanker === u || tanker.id === u.id || !performance(tanker).tanker) return 'no such tanker';
  const { sheet } = performance(u), t = performance(tanker).tanker!;
  if (!sheet.receiver) return `${sheet.shortName} cannot refuel in the air`;
  if (t.get(sheet.receiver.method === 'boom' ? 'boomRate' : 'drogueRate') <= 0) return `${performance(tanker).sheet.shortName} has no ${sheet.receiver.method}`;
  return null;
}

/** Kilograms a tanker can still pass and get home itself. */
export function spareFuel(tanker: Unit, perf: Performance, home: Pick<Unit, 'pos' | 'speed'> | null): number {
  const keep = home ? fuelToReach(tanker, home, perf) + 0.01 * perf.get('fuelCapacity') : KEEP * perf.get('fuelCapacity');
  return Math.max(0, Math.min(tanker.fuel - keep, perf.tanker!.get('maxOffload') - (tanker.given ?? 0)));
}

/** Kilograms per second, limited by whichever side is slower. */
export const flowRate = (tanker: Performance, receiver: Performance): number =>
  Math.min(tanker.tanker!.get(receiver.sheet.receiver!.method === 'boom' ? 'boomRate' : 'drogueRate'), receiver.receiver!.get('rate'));
/** How many can take fuel at once. */
export const places = (tanker: Performance, method: RefuelMethod): number => (method === 'boom' ? 1 : Math.floor(tanker.tanker!.get('drogues')));

/** Calls aircraft in, passes fuel and sends them off. Runs before anything moves. */
export function runRefuelling(ctx: RefuelContext): void {
  const { time } = ctx, queues = new Map<string, Unit[]>();
  for (const u of ctx.units) {
    if (u.status !== 'active' || u.nav.kind !== 'refuel') continue;
    const tanker = ctx.unit(u.nav.tankerId);
    if (tanker?.status !== 'active' || tanker.nav.kind === 'land' || tanker.fuel <= 0) {
      const { taken } = u.nav;
      u.nav = { kind: 'hold' };
      ctx.emit('refuelFailed', u, `${u.name} cannot refuel${taken > 0 ? ' any further' : ''}: ${tanker?.name ?? 'the tanker'} ${tanker?.status === 'lost' ? 'is lost' : tanker?.status === 'active' ? 'has left' : 'is not in the air'}.`);
      continue;
    }
    const q = queues.get(tanker.id); if (q) q.push(u); else queues.set(tanker.id, [u]);
  }
  for (const [id, all] of queues) {
    const tanker = ctx.unit(id)!, tp = ctx.performance(tanker), t = tp.tanker!, share = (u: Unit) => u.fuel / ctx.performance(u).get('fuelCapacity');
    let spare = spareFuel(tanker, tp, ctx.home(tanker));
    const method = (u: Unit) => ctx.performance(u).sheet.receiver!.method;
    let hooked = all.filter((u) => u.nav.kind === 'refuel' && u.nav.state === 'contact');
    for (const u of all) {
      if (u.nav.kind !== 'refuel') continue;
      const nav = u.nav, perf = ctx.performance(u), goal = nav.upTo * perf.get('fuelCapacity'), gap = distance(u.pos, tanker.pos), level = Math.abs(u.altitude - tanker.altitude) < 150;
      const done = u.fuel >= goal - 1, dry = spare <= 0;
      if (nav.state !== 'contact') {
        nav.state = gap < BESIDE && level ? 'waiting' : 'joining';
        if (!(gap < JOIN_RANGE && (done || dry))) continue;
      } else if (!done && !dry) {
        if (time < nav.readyAt || !level || distance(u.pos, behind(tanker, slot(u, hooked))) > HOOKED) continue;
        const kg = Math.min(flowRate(tp, perf), goal - u.fuel, spare); // one second's worth
        u.fuel += kg; tanker.fuel -= kg; tanker.given = (tanker.given ?? 0) + kg; nav.taken += kg; spare -= kg;
        if (share(u) > perf.get('fuelLowFraction')) u.fuelLowWarned = false;
        if (u.fuel < goal - 1 && spare > 0) continue;
      }
      const full = u.fuel >= goal - 1, quiet = ctx.onMission(u);
      u.nav = { kind: 'hold' }; hooked = hooked.filter((x) => x !== u);
      if (full) ctx.emit('refuelled', u, `${u.name} has refuelled from ${tanker.name}: ${Math.round(100 * share(u))}% fuel.`, quiet ? 'log' : undefined);
      else ctx.emit('refuelFailed', u, `${tanker.name} has no more fuel to give: ${u.name} has ${Math.round(100 * share(u))}%.`);
    }
    // The next in goes by who is lowest. A tanker trails its hoses or works its boom, not both at once.
    const waiting = all.filter((u) => u.nav.kind === 'refuel' && u.nav.state === 'waiting').sort((a, b) => share(a) - share(b));
    for (const u of waiting) {
      if (hooked.length && (method(hooked[0]!) !== method(u) || hooked.length >= places(tp, method(u)))) continue;
      if (u.nav.kind !== 'refuel') continue;
      u.nav.state = 'contact'; u.nav.readyAt = time + Math.round(t.get('hookUp')); hooked.push(u);
      ctx.emit('refuelling', u, `${u.name} is hooking up to ${tanker.name}.`);
    }
  }
}

const slot = (u: Unit, hooked: Unit[]): number => (hooked.length > 1 ? (hooked[0] === u ? -1 : 1) : 0);
/** Just behind the tanker, or behind one of its wings. */
const behind = (tanker: Unit, side: number): LatLon => destination(tanker.pos, tanker.course + 180 + side * 25, 60);

/** Steers an aircraft to its tanker and keeps it there: beside until called, then behind. */
export function joinTanker(u: Unit, perf: Performance, ctx: Pick<RefuelContext, 'unit' | 'units'>): void {
  const nav = u.nav;
  if (nav.kind !== 'refuel') return;
  const tanker = ctx.unit(nav.tankerId), lim = speedLimits(u, perf);
  if (!tanker) return;
  const gap = distance(u.pos, tanker.pos), RAD = Math.PI / 180;
  if (gap > JOIN_RANGE) { // wait here, circling
    nav.course = wrap360(u.course + 3); u.orderedSpeed = clamp(1.35 * lim.min, lim.min, lim.max);
    return;
  }
  u.orderedAltitude = Math.min(tanker.altitude, perf.get('ceiling'));
  const mates = ctx.units.filter((x) => x.nav.kind === 'refuel' && x.nav.tankerId === tanker.id && x.status === 'active' && (x.nav.state === 'contact') === (nav.state === 'contact')), i = mates.indexOf(u);
  const place = nav.state === 'contact' ? behind(tanker, slot(u, mates)) : destination(tanker.pos, tanker.course + (i % 2 ? 120 : -120), (0.3 + 0.15 * Math.floor(i / 2)) * NM);
  const off = distance(u.pos, place), way = bearing(u.pos, place) * RAD, close = Math.min(off / 12, 0.5 * lim.max);
  const e = tanker.speed * Math.sin(tanker.course * RAD) + close * Math.sin(way), n = tanker.speed * Math.cos(tanker.course * RAD) + close * Math.cos(way);
  nav.course = wrap360(Math.atan2(e, n) / RAD);
  u.orderedSpeed = clamp(Math.hypot(e, n), lim.min, Math.min(lim.max, Math.max(1.15 * perf.get('cruiseSpeed'), tanker.speed + 40 * KNOT)));
}

// ---------- for planning: the same rules, worked through ahead of time ----------

/** Allowed for getting from the meeting point to the tanker's side. */
export const JOIN_TIME = 100;

/**
 * Works a group's refuelling through on ghosts, which it leaves refuelled. Lowest first, as many at
 * once as the tanker can take. `spare` is what the tanker can give in all.
 */
export function planRefuelling(ghosts: Unit[], perfs: Performance[], tanker: Performance, altitude: number, upTo: number, spare: number): { seconds: number; kg: number; short: boolean } {
  const speed = tanker.tanker!.get('speed'), all = ghosts.map((g, i) => {
    const perf = perfs[i]!, cap = perf.get('fuelCapacity'), lim = speedLimits(g, perf, altitude), v = clamp(speed, lim.min, lim.max);
    g.altitude = altitude;
    return { g, perf, goal: upTo * cap, burn: () => holdBurn(g, perf, altitude, v), method: perf.sheet.receiver!.method, share: g.fuel / cap, end: 0, at: 0 };
  });
  const burn = (x: (typeof all)[number], to: number) => { while (x.at < to && x.g.fuel > 0) { const dt = Math.min(60, to - x.at); x.g.fuel = Math.max(0, x.g.fuel - x.burn() * dt); x.at += dt; } x.at = Math.max(x.at, to); };
  let kg = 0, clock = JOIN_TIME, short = false;
  const left = [...all].sort((a, b) => a.share - b.share);
  while (left.length) {
    const { method } = left[0]!, same = left.filter((x) => x.method === method), free = Array.from({ length: places(tanker, method) }, () => clock);
    for (const x of same) {
      left.splice(left.indexOf(x), 1);
      const k = free.indexOf(Math.min(...free));
      burn(x, free[k]!);
      if (x.g.fuel >= x.goal - 1) { x.end = x.at; continue; }
      burn(x, free[k]! + tanker.tanker!.get('hookUp'));
      const rate = flowRate(tanker, x.perf), need = Math.max(0, x.goal - x.g.fuel), wanted = (need * rate) / Math.max(1, rate - x.burn()), got = Math.min(wanted, Math.max(0, spare));
      if (got < wanted - 1) short = true;
      spare -= got; kg += got;
      const t = got / rate; x.g.fuel = Math.min(x.goal, x.g.fuel + got - x.burn() * t); x.at += t; x.end = x.at; free[k] = x.at;
    }
    clock = Math.max(...free);
  }
  const seconds = Math.max(...all.map((x) => x.end));
  for (const x of all) burn(x, seconds);
  return { seconds, kg, short };
}
