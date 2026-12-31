import type { World } from './world';
import type { Unit } from './unit';
import {
  type Mission,
  type DecoyPoint,
  type Jam,
  type MissionSpec,
  type Profile,
  type Role,
  type Waypoint,
  resolveTime,
} from './missions/types';
import { makePlan, type Problem, type Plan } from './missions/plan';
import { bearing, destination, distance, turnBetween, type LatLon } from './geo';
import { reach, speed, weapons } from './combat';
import { NM, clamp } from './measure';
import type { OrderResult } from './orders';
import echoJ from '../../data/weapons/echo-j.json';
import echo from '../../data/weapons/echo.json';

export interface Signal {
  id: string;
  side: string;
  domain: 'air';
  pos: LatLon;
  altitude: number;
  speed: number;
  course: number;
  echo: number;
}
interface Drone extends Signal {
  profile: Profile;
  remaining: number;
  route: DecoyPoint[];
  variant: string;
  jam?: Jam;
  orbit: number;
  transmitting: boolean;
  aim: number;
  age: number;
  initial: number;
}
interface Entry {
  unit: string;
  time: number;
  what: string;
  pos: LatLon;
  fuel?: number;
}
const model = (id: string) => (id === 'echo-j' ? echoJ : echo);
export const signatures = Object.keys(echo.returns);
const drone = (id?: string) => id === 'echo' || id === 'echo-j';
const lead: Record<Role, number> = { striker: 0, escort: -120, jammer: -300, 'decoy carrier': -180, tanker: -600 };
export const roles = Object.keys(lead) as Role[];
export const profiles: Profile[] = ['cruise', 'pop-up', 'fighter', 'route'];
const clean = (p: LatLon) => ({ lat: p.lat, lon: p.lon });
const finite = (p: LatLon) =>
  Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 && Number.isFinite(p.lon) && Math.abs(p.lon) <= 180;
const projection = (a: LatLon, b: LatLon, t: number) =>
  destination(a, bearing(a, b), distance(a, b) * clamp(t, 0, 1));

/** A role gives a starting route and arrival slot. The draft remains independently editable. */
export function layout(u: Unit, role: Role, route: Waypoint[]): MissionSpec {
  const air = u.domain === 'air',
    altitude = air
      ? { striker: 6000, escort: 8000, jammer: 7000, 'decoy carrier': 5000, tanker: 6500 }[role]
      : undefined;
  const points: Waypoint[] = route.map((p) => ({
    ...(role === 'escort' || role === 'jammer' || role === 'tanker'
      ? projection(u.pos, p, role === 'escort' ? 0.95 : role === 'jammer' ? 0.72 : 0.45)
      : clean(p)),
    time: p.time,
    altitude: air ? (p.altitude ?? altitude) : undefined,
    refuel: air && role !== 'tanker' ? p.refuel : undefined,
  }));
  const last = points.at(-1);
  if (last && !last.time) last.time = { h: lead[role] };
  const spec: MissionSpec = {
    kind: 'transit',
    name: u.name + ' · ' + role,
    unitIds: [u.id],
    route: points,
    task: { role },
    altitude,
    thenReturn: air,
  };
  if (role === 'tanker' && last) {
    points.pop();
    spec.kind = 'tanker';
    spec.station = clean(last);
    spec.onStation = last.time;
    spec.finish = { h: 1800 };
  }
  if (role === 'jammer' && last) {
    spec.task!.jam = { from: -300, until: 600, heading: Math.round(bearing(u.pos, last)) % 360, width: 90 };
    points.push({ ...projection(last, u.pos, 0.7), time: { h: 600 }, altitude });
  }
  return spec;
}

export class Strikes {
  state = {
    serial: 0,
    drones: [] as Drone[],
    jamming: [] as { mission: number; unit: string; heading: number; width: number }[],
  };
  constructor(private w: World) {}
  signals(): Signal[] {
    const out: Signal[] = [...this.state.drones];
    for (const r of this.w.combat.state.rounds)
      if (r.domain === 'missile')
        out.push({
          id: 'round:' + r.id,
          side: r.side,
          domain: 'air',
          pos: r.pos,
          altitude: r.altitude,
          course: r.course,
          speed: r.speed,
          echo: weapons.get(r.weapon)?.figures.radarCrossSection?.value ?? -15,
        });
    return out;
  }
  interference(receiver: Unit) {
    let loss = 0;
    for (const j of this.state.jamming) {
      const u = this.w.unit(j.unit)!;
      if (
        u.side === receiver.side ||
        u.status !== 'active' ||
        Math.abs(turnBetween(j.heading, bearing(u.pos, receiver.pos))) > j.width / 2
      )
        continue;
      loss += 12 / (1 + (distance(u.pos, receiver.pos) / (60 * NM)) ** 2);
    }
    for (const d of this.state.drones)
      if (
        d.transmitting &&
        d.side !== receiver.side &&
        Math.abs(turnBetween(d.aim, bearing(d.pos, receiver.pos))) <= d.jam!.width / 2
      )
        loss += model(d.variant).figures.power.value / (1 + (distance(d.pos, receiver.pos) / (60 * NM)) ** 2);
    return Math.min(18, loss);
  }
  check(side: string, hour: number, specs: MissionSpec[]) {
    const world = this.w,
      ctx = world.planContext(side),
      events: Entry[] = [],
      problems: Problem[] = [],
      plans = new Map<string, Plan>();
    const issue = (text: string, level: Problem['level'] = 'error') => problems.push({ level, text });
    if (!specs.length || !Number.isFinite(hour) || hour < world.time) {
      issue('Select units and a future H-hour.');
      return { events, problems, plans };
    }
    ctx.hHour = hour;
    const booked = ctx.missions().slice();
    ctx.missions = () => booked;
    const tracks = world.combat.tracks(side);
    for (const spec of this.sorted(specs)) {
      const u = world.unit(spec.unitIds[0] ?? ''),
        role = spec.task?.role;
      if (
        !u ||
        u.side !== side ||
        u.status === 'lost' ||
        u.domain === 'land' ||
        spec.unitIds.length !== 1 ||
        plans.has(u.id) ||
        !role ||
        !roles.includes(role)
      ) {
        issue('Assign one available unit per role row.');
        continue;
      }
      const warn = (s: string, l: Problem['level'] = 'error') => issue(u.name + ' · ' + s, l);
      if (spec.start && resolveTime(spec.start, hour)! < world.time) warn('Start time has passed.', 'bad');
      if (role === 'decoy carrier' && !spec.route.some((p) => drone(p.release?.weapon)))
        warn('Set an Echo release for the decoy carrier.');
      if (role === 'striker' && !spec.route.some((p) => p.release)) warn('No releases scheduled.', 'bad');
      if (world.missions.of(u.id)) warn('Already assigned. Cancel its mission first.');
      if ((role === 'tanker') !== (spec.kind === 'tanker') || !['transit', 'tanker'].includes(spec.kind) && !(role==='escort'&&spec.escort&&['escort','patrol'].includes(spec.kind)))
        warn('Invalid route for role.');
      if (
        spec.route.some((p) => !finite(p) || (p.altitude !== undefined && p.altitude < 0)) ||
        (spec.station && !finite(spec.station))
      ) {
        warn('Invalid waypoint');
        continue;
      }
      const plan = makePlan(ctx, spec, (t) => world.clock(t));
      plans.set(u.id, plan);
      for (const p of plan.problems) warn(p.text, p.level);
      if (plan.problems.some((p) => p.level === 'error')) continue;
      // Only the fields read by tankerOffer are needed for provisional reservations.
      booked.push({
        spec,
        status: 'waiting',
        members: [{ unitId: u.id, state: 'on' }],
        meetings: plan.meetings,
        name: u.name,
      } as Mission);
      const add = (time: number, what: string, pos: LatLon, fuel?: number) =>
        events.push({ unit: u.name, time, what, pos: clean(pos), fuel });
      add(plan.start, role + ' · start', u.pos);
      if(spec.escort&&plan.end!==null)add(plan.end,spec.escort.mode+' escort ends',spec.station??world.unit(spec.escortId??'')?.pos??u.pos)
      const jam = spec.task?.jam;
      if (role === 'jammer' && !jam) warn('Set jamming start and stop times.');
      if (jam) {
        if (role !== 'jammer' || u.typeId !== 'ea-18g') warn('Jamming requires a Growler.');
        if (
          ![jam.from, jam.until, jam.heading, jam.width].every(Number.isFinite) ||
          jam.from >= jam.until ||
          jam.width <= 0 ||
          jam.width > 360 ||
          jam.heading < 0 ||
          jam.heading > 360
        )
          warn('Invalid sector or interval.');
        if (jam.track !== undefined && !tracks.some((t) => t.id === jam.track && t.estimate && !t.lost))
          warn('No fix for selected emitter.');
        if (hour + jam.from < plan.start || hour + jam.until > (plan.end ?? Infinity))
          warn('Window extends outside mission.', 'bad');
        for (const [time, label] of [
          [jam.from, 'Jam on'],
          [jam.until, 'Jam off'],
        ] as const)
          add(hour + time, label, this.location(plan, hour + time) ?? u.pos);
      }
      if (spec.route.some((p, i) => p.release && !plan.legs.some((l) => l.to === i)))
        warn('Route ends before a planned release.');
      const spent = new Map<string, number>();
      for (const l of plan.legs) {
        const p = plan.path[l.to]!;
        add(l.arrive, p.role === 'way' ? 'WP ' + (l.to + 1) : p.role, p, l.fuel);
        if (l.refuel) add(l.arrive + l.refuel.seconds, 'Refuel complete', p, l.refuel.fuel);
        const r = p.role === 'way' ? p.release : undefined;
        if (!r) continue;
        const t = resolveTime(r.at, hour) ?? l.arrive,
          at = r.at ? this.location(plan, t) : p;
        if (
          !Number.isFinite(t) ||
          !at ||
          t < plan.start ||
          t > plan.legs.at(-1)!.arrive ||
          (r.at && plan.path[plan.legs.find((x) => x.arrive >= t)?.to ?? -1]?.role === 'home')
        ) {
          warn('Release outside route.');
          continue;
        }
        const weapon = weapons.get(r.weapon),
          count = (spent.get(r.weapon) ?? 0) + r.count;
        if (!weapon || !Number.isInteger(r.count) || r.count < 1 || r.count > 32) {
          warn('Invalid store or count.');
          continue;
        }
        spent.set(r.weapon, count);
        const available =
          u
            .arms!.bays.filter((b) => !u.arms!.disabled.includes('mount:' + b.id))
            .reduce((sum, b) => sum + (b.load[r.weapon] ?? 0), 0) -
          world.combat.state.queue
            .filter((q) => q.unit === u.id && q.weapon === r.weapon)
            .reduce((s, q) => s + q.remaining, 0);
        if (count > available) warn('Insufficient ' + weapon.shortName + ' (' + available + ' available).');
        add(t, 'Release ' + r.count + ' × ' + weapon.shortName + ' ' + (r.profile ?? ''), at);
        if (drone(r.weapon)) {
          const f = model(r.weapon).figures;
          if (!r.profile || !profiles.includes(r.profile) || r.route?.some((x) => !finite(x)))
            warn('Check decoy profile and route.');
          if (u.domain !== 'air' || (p.altitude ?? spec.altitude ?? u.altitude) > f.ceiling.value)
            warn('Outside Echo launch height.');
          if (r.signature && !signatures.includes(r.signature)) warn('Unknown radar return.');
          if (r.jam) {
            const j = r.jam;
            if (
              !model(r.weapon).jammer ||
              ![j.from, j.until, j.heading, j.width].every(Number.isFinite) ||
              j.from >= j.until ||
              j.width <= 0 ||
              j.width > 360 ||
              j.heading < 0 ||
              j.heading > 360 ||
              hour + j.until <= t ||
              hour + j.from >= t + (f.range.value * NM) / f.minSpeed.value
            )
              warn('Invalid Echo-J interval or sector.');
            if (j.track !== undefined && !tracks.some((c) => c.id === j.track && c.estimate && !c.lost))
              warn('Missing Echo-J aim track.');
            add(Math.max(t, hour + j.from), 'Echo-J on', at);
            add(hour + j.until, 'Echo-J off', at);
          }
          if (r.profile === 'route' && !r.route?.length) warn('No decoy points: continues straight.', 'info');
          let prev: LatLon = at,
            total = 0;
          for (const x of r.route ?? []) {
            const v = x.speed ?? f.speed.value,
              h = x.altitude ?? f.floor.value,
              wait = x.loiter ?? 0;
            if (
              ![v, h, wait].every(Number.isFinite) ||
              v < f.minSpeed.value ||
              v > f.speed.value ||
              h < f.floor.value ||
              h > f.ceiling.value ||
              wait < 0 ||
              wait > f.loiter.value
            )
              warn('Echo point exceeds sheet limits.');
            total += distance(prev, x) + wait * v;
            prev = x;
          }
          if (total > f.range.value * NM) warn('Decoy route exceeds endurance.');
          continue;
        }
        const c = tracks.find((x) => x.id === r.track);
        if (!c?.estimate) {
          warn('Choose a target with a fix.');
          continue;
        }
        const leg = plan.legs.find((x) => x.arrive >= t) ?? l;
        const projected = {
          ...u,
          status: 'active' as const,
          pos: at,
          altitude: plan.path[leg.to]?.altitude ?? spec.altitude ?? u.altitude,
          speed: leg.speed,
          standing: { ...u.standing, weapons: spec.weapons ?? u.standing.weapons },
        };
        const reason = world.combat.check(projected, weapon, c);
        if (reason) {
          warn(reason + ' · ' + weapon.shortName);
          continue;
        }
        const flight = distance(at, c.estimate.pos) / speed(weapon);
        if (r.count > 1 && !u.arms!.pair)
          warn('Shoot one and look delays follow-up rounds until after first ETA.', 'info');
        add(
          t + flight,
          'First ETA ' +
            c.label +
            ' · ' +
            Math.round(flight) +
            ' s flight · ' +
            Math.round(reach(weapon, projected) / NM) +
            ' nm reach',
          c.estimate.pos,
        );
      }
    }
    const air = [...plans].filter(([id]) => world.unit(id)?.domain === 'air');
    for (const [i, [id, a]] of air.entries())
      for (const [other, b] of air.slice(i + 1)) {
        const end = Math.min(a.legs.at(-1)?.arrive ?? 0, b.legs.at(-1)?.arrive ?? 0);
        for (let t = Math.max(a.start, b.start) + 30; t <= end; t += 15) {
          const x = this.location(a, t),
            y = this.location(b, t);
          if (x && y && distance(x, y) < 2 * NM && Math.abs(x.altitude - y.altitude) < 300) {
            issue(
              world.unit(id)!.name + ' / ' + world.unit(other)!.name + ' · shared airspace near ' + world.clock(t),
              'bad',
            );
            break;
          }
        }
      }
    return { events: events.sort((a, b) => a.time - b.time), problems, plans };
  }
  private location(plan: Plan, t: number) {
    const l = plan.legs.find((x) => x.arrive >= t);
    if (!l) return;
    const p = plan.path[l.to]!;
    return {
      ...projection(l.from, p, (t - l.depart) / Math.max(1, l.arrive - l.depart)),
      altitude: p.altitude ?? 0,
    };
  }
  private sorted(specs: MissionSpec[]) {
    return specs.map((s):MissionSpec=>{
    if(!s.escort)return s
    if(s.escort.mode!=='patrol')return {...s,kind:'escort',route:[]}
    const center=s.station
    return {...s,kind:'patrol',route:[],area:center?[45,135,225,315].map(a=>destination(center,a,s.escort!.distance)):[]}
    }).sort((a, b) => Number(b.kind === 'tanker') - Number(a.kind === 'tanker'));
  }
  start(side: string, hour: number, specs: MissionSpec[]): OrderResult {
    const error = this.check(side, hour, specs).problems.find((p) => p.level === 'error');
    if (error) return { ok: false, reason: error.text };
    this.w.missions.issue(side, { type: 'hHour', at: hour });
    const packageId = ++this.state.serial;
    for (const spec of this.sorted(specs)) {
      const result = this.w.missions.issue(side, { type: 'mission', spec });
      if (!result.ok) return result;
      this.w.missions.all.at(-1)!.packageId = packageId;
    }
    return { ok: true };
  }
  release(m: Mission, u: Unit, i: number) {
    const p = m.spec.route[i],
      r = p?.release;
    if (!m.spec.task || !p || !r || m.released?.includes(i)) return;
    (m.released ??= []).push(i);
    const w = this.w,
      h = w.missions.hHour[m.side] ?? null,
      expected = resolveTime(r.at ?? p.time, h);
    const diff = expected === null ? 0 : Math.round(w.time - expected);
    let why = '';
    if (
      m.status !== 'running' ||
      u.status !== 'active' ||
      m.members[0]?.state !== 'on' ||
      m.path[m.next]?.role === 'home' ||
      m.refuelling
    )
      why = 'unit unavailable';
    else if (drone(r.weapon)) {
      const f = model(r.weapon).figures;
      if (u.altitude > f.ceiling.value) why = 'above Echo ceiling';
      else if (!r.profile || !w.combat.deploy(u, r.count, r.weapon)) why = 'no ready decoys';
      else
        for (let j = 0; j < r.count; j++) {
          const route = (r.route ?? []).map((x) => ({ ...x })),
            course = (route[0] ? bearing(u.pos, route[0]) : u.course) + (j - (r.count - 1) / 2) * 5;
          this.state.drones.push({
            id: 'echo:' + ++this.state.serial,
            side: u.side,
            domain: 'air',
            pos: clean(u.pos),
            altitude: clamp(u.altitude, f.floor.value, f.ceiling.value),
            course,
            initial: course,
            speed: f.speed.value,
            echo: clamp(
              model(r.weapon).returns[(r.signature ?? 'standard') as keyof typeof echo.returns],
              f.echo.min,
              f.echo.max,
            ),
            variant: r.weapon,
            orbit: 0,
            transmitting: false,
            aim: 0,
            ...(r.jam ? { jam: { ...r.jam } } : {}),
            profile: r.profile,
            remaining: f.range.value * NM,
            route,
            age: 0,
          });
        }
    } else {
      const result = w.combat.order(
        u,
        { type: 'fire', weapon: r.weapon, count: r.count, track: r.track ?? NaN },
        m.id,
      );
      if (!result.ok) why = result.reason;
    }
    w.emit(
      why ? 'timeMissed' : 'combat',
      u,
      m.name +
        ' · ' +
        (why ? 'Not released: ' + why : 'Release order ' + r.count + ' × ' + r.weapon) +
        (expected === null
          ? ' at waypoint'
          : diff === 0
            ? ' on time'
            : ' ' + Math.abs(diff) + ' s ' + (diff > 0 ? 'late' : 'early')),
    );
  }
  step() {
    const w = this.w,
      previous = this.state.jamming;
    this.state.jamming = [];
    for (const m of w.missions.all) {
      if (!m.spec.task) continue;
      const u = w.unit(m.spec.unitIds[0]!)!,
        h = w.missions.hHour[m.side] ?? 0;
      if (m.status === 'waiting') continue;
      for (const [i, p] of m.spec.route.entries()) {
        if (!p.release || m.released?.includes(i)) continue;
        const due = resolveTime(p.release.at, h);
        if (m.status !== 'running' || m.path[m.next]?.role === 'home' || (due !== null && w.time >= due))
          this.release(m, u, i);
      }
      const jam = m.spec.task.jam;
      if (
        !jam ||
        m.status !== 'running' ||
        u.status !== 'active' ||
        m.members[0]?.state !== 'on' ||
        w.time < h + jam.from ||
        w.time >= h + jam.until
      )
        continue;
      const target =
        jam.track === undefined
          ? undefined
          : w.combat.tracks(u.side).find((c) => c.id === jam.track && !c.lost)?.estimate;
      if (jam.track !== undefined && !target) continue;
      this.state.jamming.push({
        mission: m.id,
        unit: u.id,
        heading: target ? bearing(u.pos, target.pos) : jam.heading,
        width: jam.width,
      });
    }
    for (const j of [...previous, ...this.state.jamming]) {
      const on = this.state.jamming.some((x) => x.mission === j.mission);
      if (on !== previous.some((x) => x.mission === j.mission))
        w.emit('combat', w.unit(j.unit)!, 'Jammer ' + (on ? 'on' : 'off'));
    }
    for (const d of this.state.drones) {
      const sheet = model(d.variant),
        f = sheet.figures,
        pt = d.route[0],
        j = d.jam;
      if (j && sheet.jammer) {
        const offset = w.time - (w.missions.hHour[d.side] ?? 0);
        const aim =
          j.track === undefined
            ? undefined
            : w.combat.tracks(d.side).find((x) => x.id === j.track && !x.lost)?.estimate;
        d.transmitting = offset >= j.from && offset < j.until && (j.track === undefined || !!aim);
        d.aim = aim ? bearing(d.pos, aim.pos) : j.heading;
      }
      d.age++;
      const pop = d.profile === 'pop-up',
        high = d.profile === 'fighter';
      const alt =
        pt?.altitude ??
        (high
          ? 8500
          : pop && d.age >= 60 && d.age < 105
            ? 2400
            : d.profile === 'route'
              ? d.altitude
              : f.floor.value);
      d.altitude += clamp(alt - d.altitude, -f.climb.value, f.climb.value);
      d.speed = clamp(pt?.speed ?? (high ? 235 : pop ? 245 : 265), f.minSpeed.value, f.speed.value);
      const goal =
        d.orbit > 0
          ? d.course + f.turn.value
          : pop && d.age >= 105
            ? d.initial + 160
            : d.route[0]
              ? bearing(d.pos, d.route[0])
              : d.course;
      d.course += clamp(turnBetween(d.course, goal), -f.turn.value, f.turn.value);
      d.pos = destination(d.pos, d.course, d.speed);
      d.remaining -= d.speed;
      if (d.orbit > 0) {
        if (--d.orbit <= 0) d.route.shift();
      } else if (pt && distance(d.pos, pt) < d.speed) {
        d.orbit = Math.round(pt.loiter ?? 0);
        if (!d.orbit) d.route.shift();
      }
      if ((w.terrain.elevation(d.pos) ?? 0) > d.altitude) d.remaining = 0;
    }
    this.state.drones = this.state.drones.filter((d) => d.remaining > 0);
  }
}
