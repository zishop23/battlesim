import { type DataSheet, Performance } from './datasheet';
import { type EventKind, type SimEvent } from './events';
import { type LatLon, bearing, wrap180, wrap360 } from './geo';
import { FOOT, KNOT, clamp } from './measure';
import { MOVERS } from './movement';
import { MIN_ALTITUDE, speedLimits } from './movement/air';
import { waterNeeded } from './movement/surface';
import type { Command, LoggedCommand, Order, OrderResult } from './orders';
import { Rng } from './rng';
import { type Terrain, firstShoal } from './terrain';
import type { Side, Unit } from './unit';

export interface ScenarioUnit {
  id: string; side: Side; name: string; type: string;
  lat: number; lon: number; course: number; speedKn: number; altitudeFt?: number; fuelFraction: number;
}
export interface Scenario { id: string; name: string; start: string; playerSide: Side; units: ScenarioUnit[] }

export interface WorldOptions {
  seed: number; scenario: Scenario; sheets: DataSheet[]; terrain: Terrain;
  /** Use every figure's likely value instead of drawing within its range. For tests against the data sheet. */
  likelyValues?: boolean;
}

/** The true state of everything. The screen and the AI must not read other sides' units from here (step 2 adds tracks). */
export class World {
  /** Seconds of simulated time per step. */
  static readonly STEP = 1;

  tick = 0;
  readonly startMs: number;
  readonly units: Unit[] = [];
  readonly events: SimEvent[] = [];
  readonly commands: LoggedCommand[] = [];
  readonly terrain: Terrain;
  readonly seed: number;
  private perf = new Map<string, Performance>();

  constructor({ seed, scenario, sheets, terrain, likelyValues }: WorldOptions) {
    this.seed = seed;
    this.terrain = terrain;
    this.startMs = Date.parse(scenario.start);
    for (const s of sheets) {
      this.perf.set(s.id, new Performance(s, likelyValues ? undefined : Rng.stream(seed, `type:${s.id}`)));
    }
    for (const u of scenario.units) {
      const perf = this.perf.get(u.type);
      if (!perf) throw new Error(`Scenario unit ${u.id}: no data sheet ${u.type}`);
      const altitude = (u.altitudeFt ?? 0) * FOOT, speed = u.speedKn * KNOT, air = perf.sheet.domain === 'air';
      this.units.push({
        id: u.id, side: u.side, name: u.name, typeId: u.type, domain: perf.sheet.domain, status: 'active',
        pos: { lat: u.lat, lon: u.lon }, course: u.course, speed, altitude, verticalSpeed: 0,
        fuel: perf.get('fuelCapacity') * u.fuelFraction, fuelFlow: 0, fuelLowWarned: false,
        nav: { kind: air ? 'hold' : 'none' }, orderedSpeed: speed, orderedAltitude: altitude,
      });
    }
  }

  /** Simulated seconds since the start. */
  get time(): number { return this.tick * World.STEP; }

  unit(id: string): Unit | undefined { return this.units.find((u) => u.id === id); }

  performance(u: Unit): Performance { return this.perf.get(u.typeId)!; }

  step(): void {
    this.tick++;
    const ctx = { dt: World.STEP, terrain: this.terrain, emit: this.emit };
    for (const u of this.units) {
      if (u.status !== 'active') continue;
      const perf = this.performance(u);
      MOVERS[u.domain](u, perf, ctx);
      this.burn(u, perf);
    }
  }

  run(seconds: number): void { for (let i = 0; i < seconds / World.STEP; i++) this.step(); }

  issue(cmd: Command): OrderResult {
    const u = this.unit(cmd.unitId);
    const result = this.carryOut(u, cmd);
    if (result.ok) this.commands.push({ ...structuredCloneJson(cmd), tick: this.tick });
    else if (u && u.side === cmd.side) this.emit('orderRefused', u, `${u.name}: ${result.reason}`);
    return result;
  }

  /** The complete changing state as plain data: equal snapshots mean identical runs. */
  snapshot(): string {
    return JSON.stringify({ tick: this.tick, seed: this.seed, units: this.units, events: this.events });
  }

  private emit = (kind: EventKind, u: Unit, text: string): void => {
    this.events.push({ id: this.events.length + 1, tick: this.tick, side: u.side, unitId: u.id, kind, text });
  };

  private burn(u: Unit, perf: Performance): void {
    if (u.status !== 'active' || u.fuel <= 0) return;
    u.fuel = Math.max(0, u.fuel - u.fuelFlow * World.STEP);
    const left = u.fuel / perf.get('fuelCapacity');
    if (u.fuel === 0) {
      this.emit('fuelOut', u, `${u.name} is out of fuel.`);
    } else if (!u.fuelLowWarned && left <= perf.get('fuelLowFraction')) {
      u.fuelLowWarned = true;
      this.emit('fuelLow', u, `${u.name} is low on fuel: ${Math.round(left * 100)}% left.`);
    }
  }

  private carryOut(u: Unit | undefined, { side, order }: Command): OrderResult {
    const no = (reason: string): OrderResult => ({ ok: false, reason });
    if (!u) return no('no such unit');
    if (u.side !== side) return no('that unit is not under your command');
    if (u.status !== 'active') return no('the unit is lost');
    if (u.fuel <= 0) return no('out of fuel, cannot carry out orders');
    const bad = numbersIn(order).some((n) => !Number.isFinite(n));
    if (bad) return no('the order has a missing or invalid number');

    const perf = this.performance(u);
    switch (order.type) {
      case 'course':
      case 'steer': {
        const course = order.type === 'course' ? wrap360(order.course) : bearing(u.pos, order.toward);
        u.nav = { kind: 'course', course };
        const making = this.getUnderway(u, perf);
        this.emit('order', u, `${u.name}: steer ${formatCourse(course)}${making}.`);
        break;
      }
      case 'route': {
        if (!order.points.length) return no('a route needs at least one point');
        const points = order.points.map((p) => ({ lat: clamp(p.lat, -89, 89), lon: wrap180(p.lon) }));
        const adding = order.append && u.nav.kind === 'route';
        const from = adding && u.nav.kind === 'route' ? u.nav.points[u.nav.points.length - 1]! : u.pos;
        if (adding && u.nav.kind === 'route') u.nav.points.push(...points);
        else u.nav = { kind: 'route', points, next: 0 };
        const making = this.getUnderway(u, perf);
        this.emit('order', u, `${u.name}: ${adding ? 'route extended by' : 'follow route of'} ${points.length} waypoint${points.length > 1 ? 's' : ''}${making}.`);
        if (u.domain === 'surface') {
          const legs = [from, ...points];
          if (legs.some((p, i) => i > 0 && firstShoal(this.terrain, legs[i - 1]!, p, waterNeeded(perf)))) {
            this.emit('shoalAhead', u, `${u.name} warns: that route crosses land or shoal water.`);
          }
        }
        break;
      }
      case 'speed': {
        const lim = u.domain === 'air'
          ? speedLimits(u, perf, u.orderedAltitude) : { min: 0, max: perf.get('maxSpeed') };
        u.orderedSpeed = clamp(order.speed, lim.min, Math.max(lim.min, lim.max));
        this.emit('order', u, `${u.name}: make ${Math.round(u.orderedSpeed / KNOT)} kn.`);
        break;
      }
      case 'altitude':
        if (u.domain !== 'air') return no('only aircraft take an altitude');
        u.orderedAltitude = clamp(order.altitude, MIN_ALTITUDE, perf.get('ceiling'));
        this.emit('order', u, `${u.name}: ${u.orderedAltitude > u.altitude ? 'climb' : 'descend'} to ${Math.round(u.orderedAltitude / FOOT).toLocaleString('en-US')} ft.`);
        break;
      case 'stop':
        if (u.domain === 'air') u.nav = { kind: 'hold' };
        else { u.nav = { kind: 'none' }; u.orderedSpeed = 0; }
        this.emit('order', u, `${u.name}: ${u.domain === 'air' ? 'circle here' : 'all stop'}.`);
        break;
    }
    return { ok: true };
  }

  /** A stopped ship told where to go also needs a speed: its cruising speed, unless told otherwise. */
  private getUnderway(u: Unit, perf: Performance): string {
    if (u.orderedSpeed > 0) return '';
    u.orderedSpeed = perf.get('cruiseSpeed');
    return ` at ${Math.round(u.orderedSpeed / KNOT)} kn`;
  }
}

const structuredCloneJson = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

function numbersIn(o: Order): number[] {
  const p = (x: LatLon) => [x.lat, x.lon];
  switch (o.type) {
    case 'course': return [o.course];
    case 'steer': return p(o.toward);
    case 'route': return o.points.flatMap(p);
    case 'speed': return [o.speed];
    case 'altitude': return [o.altitude];
    case 'stop': return [];
  }
}

export const formatCourse = (deg: number): string => `${String(Math.round(deg) % 360).padStart(3, '0')}°`;
