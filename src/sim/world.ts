import { type DataSheet, Performance } from './datasheet';
import { CALM, Environment, type Weather } from './environment';
import { type EventKind, type SimEvent } from './events';
import { type LatLon, bearing, wrap180, wrap360 } from './geo';
import { FOOT, KNOT, clamp } from './measure';
import { MOVERS } from './movement';
import { MIN_ALTITUDE, speedLimits } from './movement/air';
import { waterNeeded } from './movement/surface';
import type { Command, LoggedCommand, Order, OrderResult } from './orders';
import type { Contact } from './picture';
import { NEUTRAL, Sensing } from './sensors/sensing';
import { type Terrain, firstShoal } from './terrain';
import type { Side, Unit } from './unit';

export interface ScenarioUnit {
  id: string; side: Side; name: string; type: string;
  lat: number; lon: number; course: number; speedKn: number; altitudeFt?: number; fuelFraction: number;
  /** A set route, for units nobody commands yet. `loop` sends them round it again. */
  route?: [number, number][]; loop?: boolean;
  /** Emission state at the start. Radars start on unless told otherwise. */
  /** Whether it broadcasts AIS; without this, only civil ships do. */
  ais?: boolean;
  radar?: boolean; activeSonar?: boolean; towedArray?: boolean;
}
export interface Scenario { id: string; name: string; start: string; playerSide: Side; weather?: Weather; units: ScenarioUnit[] }

export interface WorldOptions {
  seed: number; scenario: Scenario; sheets: DataSheet[]; terrain: Terrain;
  /** Use every figure's likely value instead of drawing within its range. For tests against the data sheet. */
  likelyValues?: boolean;
}

/** The true state of everything. The screen and the AI must not read other sides' units from here, only contacts(). */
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
  readonly env: Environment;
  private sensing: Sensing;
  private perf = new Map<string, Performance>();

  constructor({ seed, scenario, sheets, terrain, likelyValues }: WorldOptions) {
    this.seed = seed;
    this.terrain = terrain;
    this.startMs = Date.parse(scenario.start);
    this.env = new Environment(seed, scenario.weather ?? CALM, terrain, this.startMs, Number(scenario.start.slice(5, 7)));
    for (const s of sheets) {
      this.perf.set(s.id, new Performance(s, likelyValues ? undefined : seed));
    }
    for (const u of scenario.units) {
      const perf = this.perf.get(u.type);
      if (!perf) throw new Error(`Scenario unit ${u.id}: no data sheet ${u.type}`);
      const altitude = (u.altitudeFt ?? 0) * FOOT, speed = u.speedKn * KNOT, air = perf.sheet.domain === 'air';
      this.units.push({
        id: u.id, side: u.side, name: u.name, typeId: u.type, domain: perf.sheet.domain, status: 'active',
        pos: { lat: u.lat, lon: u.lon }, course: u.course, speed, altitude, verticalSpeed: 0,
        fuel: perf.get('fuelCapacity') * u.fuelFraction, fuelFlow: 0, fuelLowWarned: false,
        nav: u.route ? { kind: 'route', points: u.route.map(([lat, lon]) => ({ lat, lon })), next: 0, ...(u.loop ? { loop: true } : {}) } : { kind: air ? 'hold' : 'none' },
        orderedSpeed: speed, orderedAltitude: altitude,
        sensors: {
          radar: (u.radar ?? true) && perf.sensors.some((s) => s.sheet.kind === 'radar'), pinging: u.activeSonar ?? false,
          ais: (u.ais ?? perf.sheet.country === 'civil') && perf.sensors.some((s) => s.sheet.kind === 'ais'),
          array: !perf.sensors.some((s) => s.sheet.mount === 'towed') ? 'none' : u.towedArray ? 'out' : 'stowed', arrayReady: 0,
        },
      });
    }
    const world = this;
    this.sensing = new Sensing(seed, sheets, {
      units: this.units, env: this.env, get time() { return world.time; }, performance: (u) => this.performance(u),
      emit: (kind, side, unitId, text, trackId) => {
        const named = text.replace(/\{([^}]+)\}/g, (_, id: string) => this.perf.get(id)?.sheet.shortName ?? this.unit(id)?.name ?? id);
        this.events.push({ id: this.events.length + 1, tick: this.tick, side, unitId, kind, text: named, ...(trackId === undefined ? {} : { trackId }) });
      },
    });
  }

  /** Simulated seconds since the start. */
  get time(): number { return this.tick * World.STEP; }

  unit(id: string): Unit | undefined { return this.units.find((u) => u.id === id); }

  /** What a side knows about everyone else, from its own sensors and reports. */
  contacts(side: Side): Contact[] { return side === NEUTRAL ? [] : this.sensing.picture(side).contacts(this.time); }

  /** The data sheet of a type a contact has been identified as. */
  sheet(typeId: string): DataSheet | undefined { return this.perf.get(typeId)?.sheet; }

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
    this.env.time = this.time;
    this.sensing.step();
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
    return JSON.stringify({ tick: this.tick, seed: this.seed, units: this.units, events: this.events, sensing: this.sensing.state() });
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
      case 'radar':
        if (!perf.sensors.some((s) => s.sheet.kind === 'radar')) return no('no radar fitted');
        u.sensors.radar = order.on;
        this.emit('order', u, `${u.name}: radar ${order.on ? 'on' : 'off'}.`);
        break;
      case 'ais':
        if (!perf.sensors.some((s) => s.sheet.kind === 'ais')) return no('no AIS set fitted');
        u.sensors.ais = order.on;
        this.emit('order', u, `${u.name}: ${order.on ? 'broadcast on AIS' : 'AIS silent, still receiving'}.`);
        break;
      case 'activeSonar':
        if (!perf.sensors.some((s) => s.figures.has('pingLevel'))) return no('no active sonar fitted');
        u.sensors.pinging = order.on;
        this.emit('order', u, `${u.name}: ${order.on ? 'go active on sonar' : 'stop pinging'}.`);
        break;
      case 'towedArray': {
        const fitted = perf.sensors.find((s) => s.sheet.mount === 'towed')?.figures, s = u.sensors;
        if (!fitted) return no('no towed array fitted');
        if (order.out === (s.array === 'out' || s.array === 'streaming')) break;
        if (order.out && u.speed > fitted.get('streamSpeed') + 0.1) return no(`slow to ${Math.round(fitted.get('streamSpeed') / KNOT)} kn to stream the towed array`);
        if (order.out && this.env.waterDepth(u.pos) < 50) return no('too shallow to stream the towed array');
        s.array = order.out ? 'streaming' : 'recovering';
        s.arrayReady = this.time + Math.round(fitted.get('streamTime'));
        this.emit('order', u, `${u.name}: ${order.out ? 'stream' : 'recover'} the towed array, ${Math.round(fitted.get('streamTime') / 60)} min.`);
        break;
      }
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
    case 'stop': case 'radar': case 'activeSonar': case 'ais': case 'towedArray': return [];
  }
}

export const formatCourse = (deg: number): string => `${String(Math.round(deg) % 360).padStart(3, '0')}°`;
