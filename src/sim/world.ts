import { Strikes } from './strikes';
import { Commander, type Doctrine } from './commander';
import { Combat, weapons } from './combat';
import { type BaseContext, approach, cannotLand, runBases, takeOff } from './bases';
import { type DataSheet, Performance } from './datasheet';
import { CALM, Environment, type Weather } from './environment';
import { EVENT_LEVEL, type EventKind, type Level, type SimEvent } from './events';
import { type LatLon, bearing, wrap180, wrap360 } from './geo';
import { FOOT, KNOT, clamp } from './measure';
import { MOVERS } from './movement';
import { MIN_ALTITUDE, speedLimits } from './movement/air';
import { keepStation } from './movement/station';
import { atPeriscopeDepth, depthOf, divingWater, SNORKEL_SPEED } from './movement/subsurface';
import { waterNeeded } from './movement/surface';
import { type Plan, type PlanContext, makePlan } from './missions/plan';
import { Missions } from './missions/runner';
import type { MissionSpec } from './missions/types';
import type { Command, LoggedCommand, Order, OrderResult, UnitCommand } from './orders';
import type { Contact } from './picture';
import { type RefuelContext, cannotRefuel, joinTanker, runRefuelling } from './refuel';
import { NEUTRAL, Sensing } from './sensors/sensing';
import { type Terrain, firstShoal } from './terrain';
import { EMISSIONS, type EmissionState, type Side, type StandingOrders, type Unit, emissionSettings, emissionStates, fitted } from './unit';

export interface ScenarioUnit {
  id: string; side: Side; name: string; type: string;
  lat: number; lon: number; course: number; speedKn: number; altitudeFt?: number; /** Submarines. */ depthM?: number; fuelFraction: number;
  /** A set route, for units nobody commands yet. `loop` sends them round it again. */
  route?: [number, number][]; loop?: boolean;
  /** Emission state at the start. Ships start with only a navigation radar on, aircraft with their radar. */
  emissions?: EmissionState;
  /** Whether it broadcasts AIS; without this, only civil ships do. */
  ais?: boolean;
  /** All radars on or off, whatever the state above says. */
  radar?: boolean; activeSonar?: boolean;
  /** Ships that have one start with it out. */
  towedArray?: boolean;
  weapons?: StandingOrders['weapons']; selfDefence?: boolean;
  /** Aircraft: the base they fly from, and whether they start there, refuelled and ready. */
  base?: string; landed?: boolean;
}
export interface Scenario { id: string; name: string; start: string; playerSide: Side; weather?: Weather; units: ScenarioUnit[] }

export interface WorldOptions {
  commander?:Doctrine;
  seed: number; scenario: Scenario; sheets: DataSheet[]; terrain: Terrain;
  /** Use every figure's likely value instead of drawing within its range. For tests against the data sheet. */
  likelyValues?: boolean;
}

/** The true state of everything. The screen and the AI must not read other sides' units from here, only contacts(). */
export class World {
  readonly strikes = new Strikes(this);
  readonly combat: Combat;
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
  /** Missions, groups and H-hour, for every side. The screen shows only the player's. */
  readonly missions: Missions;
  private sensing: Sensing;
  private perf = new Map<string, Performance>();

  readonly commander?: Commander;
  constructor({ commander, seed, scenario, sheets, terrain, likelyValues }: WorldOptions) {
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
      const altitude = perf.sheet.domain === 'subsurface' ? -(u.depthM ?? perf.get('periscopeDepth')) : (u.altitudeFt ?? 0) * FOOT, speed = u.speedKn * KNOT, air = perf.sheet.domain === 'air';
      const has = fitted(perf), start = emissionSettings(u.emissions ?? (air ? 'radars' : perf.sheet.domain === 'subsurface' ? 'silent' : 'navigation'), perf);
      this.units.push({
        id: u.id, side: u.side, name: u.name, typeId: u.type, domain: perf.sheet.domain, status: 'active',
        pos: { lat: u.lat, lon: u.lon }, course: u.course, speed, altitude, verticalSpeed: 0,
        fuel: perf.has('fuelCapacity') ? perf.get('fuelCapacity') * u.fuelFraction : 1, fuelFlow: 0, fuelLowWarned: false,
        ...(u.base ? { homeId: u.base } : {}),
        nav: u.route ? { kind: 'route', points: u.route.map(([lat, lon]) => ({ lat, lon })), next: 0, ...(u.loop ? { loopFrom: 0 } : {}) } : { kind: air ? 'hold' : 'none' },
        orderedSpeed: speed, orderedAltitude: altitude,
        sensors: {
          ...start, ...(u.radar === undefined ? {} : { radar: u.radar && has.radar ? 'full' : 'off' }), pinging: (u.activeSonar ?? start.pinging) && has.pinging,
          ais: (u.ais ?? (start.ais || perf.sheet.country === 'civil')) && has.ais,
          array: !perf.sensors.some((s) => s.sheet.mount === 'towed') ? 'none' : u.towedArray ?? true ? 'out' : 'stowed', arrayReady: 0,
        },
        standing: { weapons: u.weapons ?? 'tight', selfDefence: u.selfDefence ?? true, returnToBase: true }, damage: 0,
      });
    }
    for (const s of scenario.units) if (s.base || s.landed) {
      const u = this.unit(s.id)!, why = cannotLand(u, this.unit(s.base ?? ''), { units: this.units, performance: (x) => this.performance(x) });
      if (why && !s.landed) { delete u.homeId; continue; } // its base is not in this scenario
      if (why) throw new Error(`Scenario unit ${u.id}: ${why}`);
      if (!s.landed) continue;
      u.status = 'landed'; u.pos = { ...this.unit(s.base!)!.pos }; u.altitude = u.speed = 0;
      u.aboard = { baseId: s.base!, state: 'ready', readyAt: 0 };
    }
    const world = this;
    this.combat = new Combat(this, this.emit);
    if (commander) {
      this.commander = new Commander(commander);
      const base = this.unit(commander.base);
      for (const u of this.units) if (base && base.side === commander.side && u.side === commander.side && u.domain === 'air') {
        u.homeId = base.id;
        const kit = commander.loads[u.id];
        if (kit && !this.combat.load(u, kit, base).ok) throw new Error('Invalid initial load for ' + u.id);
      }
    }
    this.sensing = new Sensing(seed, sheets, {
      signals:()=>this.strikes.signals(), interference:(u)=>this.strikes.interference(u),
      units: this.units, env: this.env, get time() { return world.time; }, performance: (u) => this.performance(u),
      emit: (kind, side, unitId, text, trackId) => {
        const named = text.replace(/\{([^}]+)\}/g, (_, id: string) => this.perf.get(id)?.sheet.shortName ?? this.unit(id)?.name ?? id);
        this.events.push({ id: this.events.length + 1, tick: this.tick, side, unitId, kind, level: EVENT_LEVEL[kind], text: named, ...(trackId === undefined ? {} : { trackId }) });
      },
    });
    this.missions = new Missions({
      release:(m,u,i)=>this.strikes.release(m,u,i),
      get time() { return world.time; }, plan: (side) => this.planContext(side), unit: (id) => this.unit(id),
      order: (_, unitId, order) => this.carryOut(this.unit(unitId), { side: this.unit(unitId)!.side, unitId, order }, true),
      emit: this.emit, say: (s) => this.clock(s),
    });
  }

  planContext(side: Side): PlanContext {
    return {
      time: this.time, hHour: this.missions.hHour[side] ?? null, side, terrain: this.terrain,
      unit: (id) => this.unit(id), performance: (u) => this.performance(u), contacts: () => this.contacts(side),
      airborne: (u) => { const perf = this.performance(u), up: Unit = { ...u, fuel: perf.get('fuelCapacity') }; takeOff(up, this.unit(u.aboard!.baseId)!, perf); return up; },
      missions: () => this.missions.all.filter((m) => m.side === side && (m.status === 'waiting' || m.status === 'running')), home: (u) => this.home(u),
    };
  }

  /** Where a unit goes back to: its base, or else where its mission began. */
  private home(u: Unit): Pick<Unit, 'pos' | 'speed'> | null {
    const start = this.missions.of(u.id)?.mission.home;
    return (u.homeId ? this.unit(u.homeId) : null) ?? (start ? { pos: start, speed: 0 } : null);
  }

  /** Works a mission through without starting it: what the player's plan check shows. */
  planMission(side: Side, spec: MissionSpec): Plan { return makePlan(this.planContext(side), spec, (s) => this.clock(s)); }

  /** A simulated second as hours and minutes UTC. */
  clock(seconds: number): string {
    const m = Math.round((this.startMs / 1000 + seconds) / 60), pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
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
    if (this.commander?.theatre.operations.track !== undefined)
      this.commander.theatre.operations.guard(this.commandView(this.commander.doctrine.side));
    this.strikes.step();
    this.missions.step();
    const ctx = { dt: World.STEP, terrain: this.terrain, emit: this.emit };
    const bases = this.bases;
    runBases(bases);
    runRefuelling(this.refuels);
    for (const u of this.units) {
      if (u.status !== 'active') continue;
      const perf = this.performance(u);
      if (u.nav.kind === 'station') {
        const lead = this.unit(u.nav.leadId);
        if (lead?.status === 'active') keepStation(u, lead, perf,this.missions.of(u.id)?.mission.spec.escort); else u.nav = u.domain === 'air' ? { kind: 'hold' } : { kind: 'none' };
      }
      approach(u, perf, bases);
      joinTanker(u, perf, this.refuels);
      if ((u.status as Unit['status']) !== 'active') continue; // touched down
      MOVERS[u.domain](u, perf, ctx);
      this.burn(u, perf);
    }
    this.env.time = this.time;
    this.combat.step();
    this.sensing.step();
    if (this.commander && this.time >= this.commander.next) this.commander.step(this.commandView(this.commander.doctrine.side));
  }

  private commandView(side: Side): import('./commander').Picture {
    return {
        missions: () => this.missions.all.filter(m => m.side === side && (m.status === 'running' || m.status === 'waiting')),
        plan: plan => this.issue({side, plan}, false).ok,
        time: this.time, own: this.units.filter(u => u.side === side), contacts: this.contacts(side),
        issue: (u, order) => this.issue({side, unitId:u.id, order}, false).ok,
        eligible: (u, id, c) => !this.combat.check(u, weapons.get(id)!, c),
        low: u => u.fuel < this.performance(u).get('fuelCapacity') * 0.3,
    };
  }

  private get refuels(): RefuelContext {
    return { time: this.time, units: this.units, unit: (id) => this.unit(id), performance: (u) => this.performance(u), emit: this.emit, onMission: (u) => !!this.missions.of(u.id), home: (u) => this.home(u) };
  }

  private get bases(): BaseContext {
    return { time: this.time, units: this.units, unit: (id) => this.unit(id), performance: (u) => this.performance(u), emit: this.emit, sendHome: (u) => this.missions.sendHome(u), tankerAhead: (u) => this.missions.tankerAhead(u) };
  }

  run(seconds: number): void { for (let i = 0; i < seconds / World.STEP; i++) this.step(); }

  /** Derived decisions are recomputed on replay. */
  issue(cmd: Command, log = true): OrderResult {
    if ('plan' in cmd) {
      if(cmd.plan.type==='mission'&&(cmd.plan.spec.task||cmd.plan.spec.route.some(p=>p.release)))return {ok:false,reason:'Use the strike package planner to schedule releases.'};
      const result = cmd.plan.type==='package'?this.strikes.start(cmd.side,cmd.plan.hour,cmd.plan.specs):this.missions.issue(cmd.side, cmd.plan);
      if (result.ok && log) this.commands.push({ ...structuredCloneJson(cmd), tick: this.tick });
      return result;
    }
    const u = this.unit(cmd.unitId);
    const result = this.carryOut(u, cmd);
    if (result.ok) this.missions.overridden(u!, cmd.order);
    if (result.ok) { if (log) this.commands.push({ ...structuredCloneJson(cmd), tick: this.tick }); }
    else if (u && u.side === cmd.side) this.emit('orderRefused', u, `${u.name}: ${result.reason}`);
    return result;
  }

  /** The complete changing state as plain data: equal snapshots mean identical runs. */
  snapshot(): string {
    return JSON.stringify({ commander:this.commander, tick: this.tick, seed: this.seed, strikes:this.strikes.state, combat:this.combat.state, units: this.units, events: this.events, missions: this.missions.all, groups: this.missions.groups, hHour: this.missions.hHour, sensing: this.sensing.state() });
  }

  emit = (kind: EventKind, u: Unit, text: string, level: Level = EVENT_LEVEL[kind]): void => {
    if (kind === 'orderComplete' && this.missions.of(u.id)) return; // the mission reports its own progress
    this.events.push({ id: this.events.length + 1, tick: this.tick, side: u.side, unitId: u.id, kind, level, text });
  };

  private burn(u: Unit, perf: Performance): void {
    if (u.status !== 'active' || u.domain === 'land' || (u.fuel <= 0 && u.fuelFlow >= 0)) return;
    u.fuel = Math.min(perf.get('fuelCapacity'), Math.max(0, u.fuel - u.fuelFlow * World.STEP));
    const left = u.fuel / perf.get('fuelCapacity');
    if (u.fuel === 0) {
      this.emit('fuelOut', u, `${u.name} ${u.domain === 'subsurface' ? 'has a flat battery and must snorkel' : 'is out of fuel'}.`);
    } else if (!u.fuelLowWarned && left <= perf.get('fuelLowFraction')) {
      u.fuelLowWarned = true;
      this.emit('fuelLow', u, `${u.name} is low on ${u.domain === 'subsurface' ? 'battery' : 'fuel'}: ${Math.round(left * 100)}% left.`, this.missions.of(u.id)?.member.state === 'returning' ? 'log' : undefined);
    }
  }

  /** Checks an order and does it. `quiet` for orders a mission gives, which would swamp the log. */
  private carryOut(u: Unit | undefined, { side, order }: UnitCommand, quiet = false): OrderResult {
    const say = (kind: EventKind, about: Unit, text: string) => { if (!quiet) this.emit(kind, about, text); };
    const no = (reason: string): OrderResult => ({ ok: false, reason });
    if (!u) return no('no such unit');
    if (u.side !== side) return no('that unit is not under your command');
    if (u.status === 'lost') return no('the unit is lost');
    if (u.domain === 'land') return no('a base cannot be ordered about');
    if (u.status === 'landed' && order.type !== 'load' && order.type !== 'launch' && order.type !== 'standing') return no('it is on the ground: launch it first');
    if (order.type !== 'load' && u.fuel <= 0 && u.domain !== 'subsurface') return no('out of fuel, cannot carry out orders');
    const bad = numbersIn(order).some((n) => !Number.isFinite(n));
    if (bad) return no('the order has a missing or invalid number');

    const perf = this.performance(u);
    switch (order.type) {
      case 'exchange': case 'fire': case 'load': case 'doctrine': return this.combat.order(u,order);
      case 'course':
      case 'steer': {
        const course = order.type === 'course' ? wrap360(order.course) : bearing(u.pos, order.toward);
        u.nav = { kind: 'course', course };
        const making = this.getUnderway(u, perf);
        say('order', u, `${u.name}: steer ${formatCourse(course)}${making}.`);
        break;
      }
      case 'route': {
        if (!order.points.length) return no('a route needs at least one point');
        const points = order.points.map((p) => ({ lat: clamp(p.lat, -89, 89), lon: wrap180(p.lon) }));
        const adding = order.append && u.nav.kind === 'route';
        const from = adding && u.nav.kind === 'route' ? u.nav.points[u.nav.points.length - 1]! : u.pos;
        if (adding && u.nav.kind === 'route') u.nav.points.push(...points);
        else u.nav = { kind: 'route', points, next: clamp(Math.floor(order.from ?? 0), 0, points.length - 1), ...(order.loopFrom === undefined ? {} : { loopFrom: clamp(Math.floor(order.loopFrom), 0, points.length - 1) }) };
        const making = this.getUnderway(u, perf);
        say('order', u, `${u.name}: ${adding ? 'route extended by' : 'follow route of'} ${points.length} waypoint${points.length > 1 ? 's' : ''}${making}.`);
        if (u.domain !== 'air' && !quiet) {
          const legs = [from, ...points];
          if (legs.some((p, i) => i > 0 && firstShoal(this.terrain, legs[i - 1]!, p, u.domain === 'surface' ? waterNeeded(perf) : divingWater(perf)))) {
            say('shoalAhead', u, `${u.name} warns: that route crosses land or shoal water.`);
          }
        }
        break;
      }
      case 'speed': {
        const lim = u.domain === 'air'
          ? speedLimits(u, perf, u.orderedAltitude) : { min: 0, max: perf.get('maxSpeed') };
        u.orderedSpeed = clamp(order.speed, lim.min, Math.max(lim.min, lim.max));
        say('order', u, `${u.name}: make ${Math.round(u.orderedSpeed / KNOT)} kn.`);
        break;
      }
      case 'altitude':
        if (u.domain !== 'air') return no('only aircraft take an altitude');
        u.orderedAltitude = clamp(order.altitude, MIN_ALTITUDE, perf.get('ceiling'));
        say('order', u, `${u.name}: ${u.orderedAltitude > u.altitude ? 'climb' : 'descend'} to ${Math.round(u.orderedAltitude / FOOT).toLocaleString('en-US')} ft.`);
        break;
      case 'depth': {
        if (u.domain !== 'subsurface') return no('only submarines take a depth');
        const depth = clamp(order.depth, perf.get('periscopeDepth'), perf.get('testDepth'));
        u.orderedAltitude = -depth;
        say('order', u, `${u.name}: ${depth > depthOf(u) ? 'go down' : 'come up'} to ${Math.round(depth)} m.`);
        break;
      }
      case 'snorkel':
        if (u.domain !== 'subsurface' || perf.get('chargeRate') <= 0) return no('no snorkel fitted');
        if (order.on && !atPeriscopeDepth(u, perf)) return no(`come up to ${Math.round(perf.get('periscopeDepth'))} m to snorkel`);
        if (order.on && u.speed > SNORKEL_SPEED + 0.3) return no('slow to 8 kn to snorkel');
        u.snorkelling = order.on;
        if (order.on) u.orderedSpeed = Math.min(u.orderedSpeed, SNORKEL_SPEED); // a later order to go faster lowers it again
        say('order', u, `${u.name}: ${order.on ? 'snorkel and charge the battery' : 'lower the snorkel'}.`);
        break;
      case 'land': {
        if (u.domain !== 'air') return no('only aircraft land');
        const base = this.unit(order.baseId ?? u.homeId ?? '');
        const why = order.baseId || u.homeId ? cannotLand(u, base, this.bases) : 'it has no base: name one';
        if (why) return no(why);
        u.nav = { kind: 'land', baseId: base!.id, course: u.course }; u.homeId = base!.id;
        say('landing', u, `${u.name}: land at ${base!.name}.`);
        break;
      }
      case 'refuel': {
        const tanker = this.unit(order.tankerId), upTo = order.upTo ?? 1;
        const why = u.domain !== 'air' ? 'only aircraft refuel in the air' : cannotRefuel(u, tanker, (x) => this.performance(x));
        if (why) return no(why);
        if (tanker!.status !== 'active' || tanker!.nav.kind === 'land') return no(`${tanker!.name} is not in the air to refuel from`);
        if (!(upTo > 0 && upTo <= 1)) return no('the fuel to take must be between 0 and 100%');
        u.nav = { kind: 'refuel', tankerId: tanker!.id, upTo, state: 'joining', readyAt: 0, taken: 0, course: u.course };
        say('order', u, `${u.name}: refuel from ${tanker!.name}.`);
        break;
      }
      case 'launch':
        if (u.status !== 'landed' || !u.aboard) return no('it is not at a base');
        if (u.aboard.state === 'waiting' || u.aboard.state === 'servicing') return no('it is still being refuelled');
        u.aboard.state = 'launching';
        say('order', u, `${u.name}: take off.`);
        break;
      case 'stop':
        if (u.domain === 'air') u.nav = { kind: 'hold' };
        else { u.nav = { kind: 'none' }; u.orderedSpeed = 0; }
        say('order', u, `${u.name}: ${u.domain === 'air' ? 'circle here' : 'all stop'}.`);
        break;
      case 'radar':
        if (!perf.sensors.some((s) => s.sheet.kind === 'radar')) return no('no radar fitted');
        if (order.mode === 'navigation' && !fitted(perf).navigation) return no('no navigation radar fitted');
        u.sensors.radar = order.mode;
        say('order', u, `${u.name}: ${order.mode === 'full' ? 'radar on' : order.mode === 'off' ? 'radar off' : 'navigation radar only'}.`);
        break;
      case 'emissions': {
        if (!emissionStates(perf).includes(order.state) && order.state === 'navigation') return no('no navigation radar fitted');
        Object.assign(u.sensors, emissionSettings(order.state, perf));
        say('order', u, `${u.name}: emissions ${EMISSIONS[order.state].name}.`);
        break;
      }
      case 'standing':
        if (order.weapons) u.standing.weapons = order.weapons;
        if (order.selfDefence !== undefined) u.standing.selfDefence = order.selfDefence;
        if (order.returnToBase !== undefined) u.standing.returnToBase = order.returnToBase;
        say('order', u, `${u.name}: weapons ${u.standing.weapons}, self-defence ${u.standing.selfDefence ? 'allowed' : 'not allowed'}.`);
        break;
      case 'station': {
        const lead = this.unit(order.leadId);
        if (!lead || lead === u || lead.side !== side || lead.status !== 'active') return no('no such unit to keep station on');
        u.nav = { kind: 'station', leadId: lead.id, angle: order.angle, distance: order.distance, course: u.course };
        say('order', u, `${u.name}: keep station on ${lead.name}.`);
        break;
      }
      case 'ais':
        if (!perf.sensors.some((s) => s.sheet.kind === 'ais')) return no('no AIS set fitted');
        u.sensors.ais = order.on;
        say('order', u, `${u.name}: ${order.on ? 'broadcast on AIS' : 'AIS silent, still receiving'}.`);
        break;
      case 'activeSonar':
        if (!perf.sensors.some((s) => s.figures.has('pingLevel'))) return no('no active sonar fitted');
        u.sensors.pinging = order.on;
        say('order', u, `${u.name}: ${order.on ? 'go active on sonar' : 'stop pinging'}.`);
        break;
      case 'towedArray': {
        const fitted = perf.sensors.find((s) => s.sheet.mount === 'towed')?.figures, s = u.sensors;
        if (!fitted) return no('no towed array fitted');
        if (order.out === (s.array === 'out' || s.array === 'streaming')) break;
        if (order.out && this.tick > 0 && u.speed > fitted.get('streamSpeed') + 0.1) return no(`slow to ${Math.round(fitted.get('streamSpeed') / KNOT)} kn to stream the towed array`);
        if (order.out && this.env.waterDepth(u.pos) < 50) return no('too shallow to stream the towed array');
        if (this.tick === 0) { // before the start there is time to do it properly
          s.array = order.out ? 'out' : 'stowed';
          say('order', u, `${u.name}: start with the towed array ${order.out ? 'out' : 'in'}.`);
          break;
        }
        s.array = order.out ? 'streaming' : 'recovering';
        s.arrayReady = this.time + Math.round(fitted.get('streamTime'));
        say('order', u, `${u.name}: ${order.out ? 'stream' : 'recover'} the towed array, ${Math.round(fitted.get('streamTime') / 60)} min.`);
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
    case 'depth': return [o.depth];
    case 'refuel': return [o.upTo ?? 1];
    case 'station': return [o.angle, o.distance];
    case 'fire': return [o.track,o.count]; case 'exchange': case 'load': case 'doctrine': return [];
    case 'emissions': case 'standing':
    case 'land': case 'launch': case 'snorkel': case 'stop': case 'radar': case 'activeSonar': case 'ais': case 'towedArray': return [];
  }
}

export const formatCourse = (deg: number): string => `${String(Math.round(deg) % 360).padStart(3, '0')}°`;
