import catalog from './catalog';
import { bearing, destination, distance, turnBetween, type LatLon } from './geo';
import { KNOT, NM, FOOT } from './measure';
import type { World } from './world';
import type { Unit } from './unit';
import type { OrderResult } from './orders';
import type { Contact } from './picture';
import { Rng } from './rng';

type Counts = Record<string, number>;
type Figures = Record<string, { value: number }>;
interface Weapon {
  id: string;
  shortName: string;
  kind: string;
  targets: string[];
  figures: Figures;
  against?: string;
  seeker?: string;
  payload?: string;
  link?: boolean;
}
export const weapons = new Map<string, Weapon>(catalog.map((w) => [w.id, w]));
const val = (w: Weapon, k: string, f = 0) => w.figures[k]?.value ?? f;
interface Mount {
  accepts?: Counts;
  name?: string;
  id: string;
  kind: string;
  load: Counts;
  figures: Figures;
}
interface Bay extends Mount {
  next: number;
  tubes: number[];
}
interface Fit {
  mounts?: Mount[];
  loadouts?: { id: string; name: string; items: Counts; inside?: Counts }[];
  base?: { stock?: Counts };
  dispensers?: Counts;
  compartments?: { name: string; systems: string[]; from: number; to: number }[];
}
export interface Arms {
  bays: Bay[];
  stock: Counts;
  kit: string;
  mass: number;
  drag: number;
  pair: boolean;
  blind: boolean;
  disabled: string[];
  hits: string[];
  fire: number;
  water: number;
  serviced?: boolean;
  evasion?: { course: number; until: number };
}
export type CombatOrder =
  | { type: 'exchange'; bay: string; from: string; to: string }
  | { type: 'load'; kit: string }
  | { type: 'fire'; track: number; weapon: string; count: number }
  | { type: 'doctrine'; pair: boolean };
interface Aim {
  pos: LatLon;
  course: number;
  speed: number;
  altitude: number;
  domain: string;
}
interface Round extends Aim {
  id: number;
  owner: string;
  side: string;
  weapon: string;
  aim: Aim;
  track?: number;
  intercept?: number;
  left: number;
  dead: boolean;
  lock?: string;
  lure?: number;
  checked: number[];
  wire?: boolean;
  run: number;
  warned?: boolean;
}
interface Lure extends Aim {
  id: number;
  expires: number;
  weapon: string;
  side: string;
}
const bay = (id: string, load: Counts = {}): Bay => ({
  id,
  load: { ...load },
  kind: id,
  figures: {},
  next: 0,
  tubes: [],
});
export const speed = (w: Weapon) => val(w, 'boostSpeed') || KNOT * (val(w, 'cruiseSpeed') || val(w, 'speed'));
const point = (x: Aim, t: number) => destination(x.pos, x.course, x.speed * t);
const slant = (a: Aim, b: Aim) => Math.hypot(distance(a.pos, b.pos), a.altitude - b.altitude);
const clamp = (x: number, r: number) => Math.max(-r, Math.min(r, x));
export function reach(w: Weapon, u: Unit) {
  const base = val(w, 'range') * (w.kind === 'gun' ? 1 : NM);
  if (u.domain !== 'air') return base;
  const ref = val(w, 'refSpeed', 400) * KNOT,
    h = val(w, 'refAltitude', 20000) * FOOT;
  return base * Math.max(0.3, 1 + clamp((u.speed - ref) / 900 + (u.altitude - h) / 30000, 0.65));
}
function ready(u: Unit, b: Bay, id: string, t: number, n = 1) {
  return (
    !u.arms!.disabled.includes('mount:' + b.id) &&
    b.next <= t &&
    (b.load[id] ?? 0) >= n &&
    (!b.tubes.length || b.tubes.some((x) => x <= t))
  );
}
function expend(b: Bay, id: string, t: number, n = 1) {
  b.load[id]! -= n;
  b.next = t + (b.figures.interval?.value ?? 1);
  const index = b.tubes.findIndex((x) => x <= t);
  if (index >= 0) b.tubes[index] = t + (b.figures.reload?.value ?? 120);
}
export class Combat {
  state = {
    rng: Rng.stream(0, 'combat'),
    serial: 0,
    rounds: [] as Round[],
    lures: [] as Lure[],
    queue: [] as { mission?:number; unit: string; track: number; weapon: string; remaining: number; wait: number; burst: number }[],
    kills: 0,
  };
  constructor(
    private world: World,
    private emit: (kind: 'combat' | 'impact', u: Unit, text: string) => void,
  ) {
    this.state.rng = Rng.stream(world.seed, 'combat');
    for (const u of world.units) {
      if (u.domain === 'land' && u.side !== 'neutral') {
        for (const side of new Set(world.units.map((x) => x.side))) {
          if (side === u.side || side === 'neutral') continue;
          const list = this.charts.get(side) ?? [];
          list.push({
            id: -1 - list.length,
            label: u.name,
            domain: 'land',
            level: 3,
            affiliation: 'hostile',
            firstSeen: 0,
            age: 0,
            lost: false,
            methods: [],
            lines: [],
            altitude: 0,
            estimate: {
              pos: { ...u.pos },
              a: 0,
              b: 0,
              angle: 0,
              course: 0,
              speed: 0,
              speedError: 0,
              stale: false,
              method: 'chart',
            },
          });
          this.charts.set(side, list);
        }
      }
      const s = this.fit(u);
      const bays = (s.mounts ?? []).map((m) => ({
        ...m,
        load: { ...m.load },
        next: 0,
        tubes: m.kind === 'tubes' ? Array<number>(m.figures.count!.value).fill(0) : [],
      }));
      if (s.loadouts) bays.push(bay('pylons'));
      if (s.dispensers) bays.push(bay('dispenser', s.dispensers));
      u.arms = {
        bays,
        stock: { ...s.base?.stock },
        kit: 'empty',
        mass: 0,
        drag: 0,
        pair: false,
        blind: false,
        disabled: [],
        hits: [],
        fire: 0,
        water: 0,
      };
    }
  }
  fit(u: Unit) {
    return this.world.performance(u).sheet as Fit;
  }
  // Fixed bases are charted at scenario start. Do not expose subsequent enemy status.
  private charts = new Map<string, Contact[]>();
  tracks(side: string) {
    return [...this.world.contacts(side), ...(this.charts.get(side) ?? [])];
  }
  deploy(u:Unit,count:number,id="echo"){
    const b=u.arms?.bays.find(x=>x.id==='pylons')
    if(u.status!=='active'||!b||!Number.isInteger(count)||count<1||!ready(u,b,id,this.world.time,count))return false
    expend(b,id,this.world.time,count);this.weigh(u);return true
  }
  private weigh(u: Unit) {
    const a = u.arms!,
      inside = this.fit(u).loadouts?.find((l) => l.id === a.kit)?.inside;
    a.mass = a.drag = 0;
    for (const [id, n] of Object.entries(a.bays.find((b) => b.id === 'pylons')?.load ?? {})) {
      const w = weapons.get(id)!;
      a.mass += n * val(w, 'mass');
      a.drag += Math.max(0, n - (inside?.[id] ?? 0)) * val(w, 'drag');
    }
  }
  load(u: Unit, id: string, initial?:Unit): OrderResult {
    const kit = this.fit(u).loadouts?.find((l) => l.id === id),
      base = initial ?? this.world.unit(u.aboard?.baseId ?? ''),
      a = u.arms!,
      rack = a.bays.find((b) => b.id === 'pylons');
    if (!base || base.status !== 'active' || base.side!==u.side || (!initial && u.aboard?.state !== 'ready') || !kit || !rack)
      return { ok: false, reason: 'Wait until ready at base' };
    const stock = { ...base.arms!.stock };
    for (const [k, n] of Object.entries(rack.load)) stock[k] = (stock[k] ?? 0) + n;
    for (const [k, n] of Object.entries(kit.items)) {
      if ((stock[k] ?? 0) < n) return { ok: false, reason: 'Insufficient stock: ' + k };
      stock[k]! -= n;
    }
    const capacity = this.world.performance(u).get('fuelCapacity');
    u.fuel = Math.min(capacity, u.fuel) + (kit.items['tank-480'] ?? 0) * val(weapons.get('tank-480')!, 'fuel');
    base.arms!.stock = stock;
    rack.load = { ...kit.items };
    a.kit = id;
    this.weigh(u);
    this.emit('combat', u, u.name + ' loaded ' + kit.name);
    return { ok: true };
  }
  order(u: Unit, o: CombatOrder,mission?:number): OrderResult {
    if (o.type === 'exchange') {
      const b = u.arms!.bays.find((b) => b.id === o.bay && b.kind === 'cells');
      const give = b?.accepts?.[o.from],
        take = b?.accepts?.[o.to];
      if (
        !b ||
        this.world.tick !== 0 ||
        !Number.isInteger(give) ||
        !Number.isInteger(take) ||
        !give ||
        !take ||
        (b.load[o.from] ?? 0) < give ||
        o.from === o.to
      )
        return { ok: false, reason: 'Exchange one packed cell before sailing' };
      b.load[o.from]! -= give;
      b.load[o.to] = (b.load[o.to] ?? 0) + take;
      return { ok: true };
    }
    if (o.type === 'load') return this.load(u, o.kit);
    if (o.type === 'doctrine') {
      u.arms!.pair = o.pair;
      return { ok: true };
    }
    const c = this.tracks(u.side).find((x) => x.id === o.track),
      w = weapons.get(o.weapon);
    if (!w || !c || !Number.isInteger(o.count) || o.count < 1 || o.count > 32)
      return { ok: false, reason: 'Invalid salvo or track' };
    const issue = this.check(u, w, c);
    if (issue) return { ok: false, reason: issue };
    const pending = this.state.queue
      .filter((q) => q.unit === u.id && q.weapon === w.id)
      .reduce((n, q) => n + q.remaining, 0);
    if (u.arms!.bays.reduce((n, b) => n + (b.load[w.id] ?? 0), 0) < pending + o.count)
      return { ok: false, reason: 'Insufficient rounds' };
    this.state.queue.push({ mission,unit: u.id, track: c.id, weapon: w.id, remaining: o.count, wait: 0, burst: 0 });
    this.emit('combat', u, u.name + ' ordered ' + o.count + ' × ' + w.shortName + ' on ' + c.label);
    return { ok: true };
  }
  check(u: Unit, w: Weapon, c: Contact) {
    if (u.status !== 'active' || !c.estimate || c.lost) return 'No current fix';
    if (
      u.standing.weapons === 'hold' ||
      c.affiliation === 'neutral' ||
      (u.standing.weapons === 'tight' && c.affiliation !== 'hostile')
    )
      return 'Standing orders prohibit fire';
    if (!w.targets.includes(c.domain) || w.kind === 'gun') return 'Incompatible target';
    const d = distance(u.pos, c.estimate.pos);
    if (d < val(w, 'minRange') * NM || d > reach(w, u)) return 'Outside launch envelope';
    if (u.domain === 'subsurface' && w.kind === 'missile' && u.altitude < -50) return 'Come up to 50 m';
    if (w.seeker === 'semi-active radar' && (u.arms!.blind || u.sensors.radar !== 'full')) return 'Needs radar';
    if (!u.arms!.bays.some((b) => b.load[w.id] && !u.arms!.disabled.includes('mount:' + b.id)))
      return 'No usable rounds';
    return '';
  }
  private salvo() {
    for (const q of this.state.queue) {
      const u = this.world.unit(q.unit)!,
        w = weapons.get(q.weapon)!,
        c = this.tracks(u.side).find((x) => x.id === q.track);
      if(q.mission!==undefined&&this.world.missions.all.some(m=>m.id===q.mission&&m.status==='cancelled')){
        q.remaining=0; this.emit('combat',u,'Pending rounds cancelled with mission');continue
      }
      if (!c || this.check(u, w, c)) {
        q.remaining = 0;
        this.emit('combat', u, 'Salvo cancelled: check track, orders and magazine');
        continue;
      }
      if (q.wait > this.world.time) continue;
      const e = c.estimate!,
        aim = {
          pos: e.pos,
          course: e.course,
          speed: e.speed,
          altitude: c.altitude ?? (c.domain === 'subsurface' ? -90 : 0),
          domain: c.domain,
        };
      if (this.launch(u, w, aim, c.id)) {
        q.remaining--;
        q.burst++;
        if (!u.arms!.pair || q.burst === 2) {
          q.burst = 0;
          q.wait = this.world.time + Math.ceil(distance(u.pos, e.pos) / speed(w)) + 2;
        }
      }
    }
    this.state.queue = this.state.queue.filter((q) => q.remaining > 0);
  }
  private launch(u: Unit, w: Weapon, aim: Aim, track?: number, intercept?: number) {
    const b = u.arms!.bays.find((x) => ready(u, x, w.id, this.world.time));
    if (!b) return false;
    expend(b, w.id, this.world.time);
    this.weigh(u);
    const course = bearing(u.pos, point(aim, distance(u.pos, aim.pos) / speed(w)));
    this.state.rounds.push({
      id: ++this.state.serial,
      weapon: w.id,
      owner: u.id,
      side: u.side,
      track,
      intercept,
      aim: {
        pos: { ...aim.pos },
        speed: aim.speed,
        course: aim.course,
        domain: aim.domain,
        altitude: aim.altitude,
      },
      pos: { ...u.pos },
      speed: w.kind === 'torpedo' ? 0 : speed(w),
      course,
      altitude: u.altitude,
      domain: w.kind === 'torpedo' ? 'torpedo' : 'missile',
      left: reach(w, u),
      dead: false,
      checked: [],
      wire: w.link,
      run: 0,
    });
    this.emit('combat', u, u.name + ' fired ' + w.shortName);
    return true;
  }
  private defend(u: Unit, r: Round, w: Weapon) {
    const a = u.arms!,
      t = this.world.time,
      d = slant(u, r),
      torp = r.domain === 'torpedo';
    if (
      !u.standing.selfDefence ||
      d > (torp ? 4200 : a.blind || u.sensors.radar !== 'full' ? 5500 : 32000) ||
      Math.abs(turnBetween(r.course, bearing(r.pos, u.pos))) > 45
    )
      return;
    if (!r.warned) {
      r.warned = true;
      this.emit('impact', u, u.name + ': incoming ' + r.domain);
    }
    if (torp) {
      // Keep the original route and speed orders for when the threat passes.
      a.evasion = { course: bearing(r.pos, u.pos), until: t + 60 };
    }
    for (const b of a.bays) {
      for (const id of Object.keys(b.load)) {
        if (!ready(u, b, id, t)) continue;
        const x = weapons.get(id)!;
        if (
          x.kind === 'decoy' &&
          (!torp ||
            !this.state.lures.some(
              (l) => l.side === u.side && l.weapon === id && distance(l.pos, u.pos) < 3000,
            )) &&
          w.seeker?.includes(x.against!) &&
          d < (torp ? 3500 : 4500)
        ) {
          const n = Math.min(b.load[id]!, val(x, 'salvo', 1));
          expend(b, id, t, n);
          b.next = t + val(x, 'interval', 5);
          this.state.lures.push({
            id: ++this.state.serial,
            weapon: id,
            side: u.side,
            pos: { ...u.pos },
            altitude: u.altitude,
            domain: u.domain,
            course: u.course,
            speed: 0,
            expires: t + val(x, 'life', 10),
          });
          this.emit('combat', u, u.name + ' deployed ' + x.shortName);
          continue;
        }
        if (torp || !x.targets.includes('missile') || d > reach(x, u) || d < val(x, 'minRange') * NM) continue;
        if (x.kind === 'gun') {
          const burst = Math.min(b.load[id]!, val(x, 'rate')),
            sigma = Math.hypot(val(x, 'aimError'), (val(x, 'dispersion') * d) / 1000);
          expend(b, id, t, burst);
          let hits = 0;
          for (let i = 0; i < burst; i++) if (Math.abs(this.state.rng.gauss() * sigma) < 0.24) hits++;
          this.emit('combat', u, u.name + ' fired ' + burst + ' rounds');
          if (hits >= val(x, 'hitsNeeded')) {
            r.dead = true;
            this.state.kills++;
            return;
          }
        } else if (
          u.domain === 'surface' &&
          (!x.seeker?.includes('radar') || (!a.blind && u.sensors.radar === 'full'))
        ) {
          const inFlight = this.state.rounds.filter((p) => !p.dead && p.intercept === r.id).length;
          if (inFlight < (a.pair ? 2 : 1)) this.launch(u, x, r, undefined, r.id);
        }
      }
    }
  }
  private damage(u: Unit, w: Weapon) {
    const a = u.arms!,
      roll = this.state.rng.next(),
      part = this.fit(u).compartments?.find((c) => roll >= c.from && roll < c.to);
    const name = part?.name ?? (roll < 0.5 ? 'engine' : 'controls');
    a.hits.push(name);
    // Mission abort thresholds measure affected compartments, never determine sinking.
    u.damage = new Set(a.hits).size / (this.fit(u).compartments?.length || 2);
    a.disabled.push(...(part?.systems ?? ['propulsion:1']));
    const radars = this.world
      .performance(u)
      .sensors.filter((s) => s.sheet.kind === 'radar' && !s.sheet.navigation);
    a.blind = radars.length > 0 && radars.every((s) => a.disabled.includes('sensor:' + s.sheet.id));
    const power = Math.max(0.25, val(w, 'warhead', 10) / 200);
    if (u.domain === 'air') {
      if (roll < 0.65 || a.hits.length > 1 || power >= 1) u.status = 'lost';
      else u.fuel *= 0.65;
    } else {
      a.fire += power * 0.15;
      if (u.domain !== 'land') a.water += power * (w.kind === 'torpedo' ? 0.55 : 0.09);
      if (u.domain === 'land' && power >= 1) u.status = 'lost';
    }
    this.emit('impact', u, u.name + ': hit in ' + name + (u.status === 'lost' ? ', lost' : ''));
  }
  private fly(r: Round) {
    const w = weapons.get(r.weapon)!,
      owner = this.world.unit(r.owner)!,
      torp = w.kind === 'torpedo',
      rng = this.state.rng;
    const p = r.intercept ? this.state.rounds.find((x) => x.id === r.intercept && !x.dead) : undefined;
    if (r.intercept && !p) {
      r.dead = true;
      return;
    }
    // SUBSIM HWT: accelerate eight knots per second, preserve a wire until the spool
    // runs out or the launching boat sprints. Refresh the solution every five seconds.
    if (torp) {
      r.speed = Math.min(speed(w), r.speed + 8 * KNOT);
      if (owner.speed > 18 * KNOT || r.run >= val(w, 'wire') * NM || owner.status !== 'active') r.wire = false;
    }
    if (r.wire && r.track && owner.status === 'active' && (!torp || this.world.time % 5 === 0)) {
      const fix = this.world.contacts(owner.side).find((c) => c.id === r.track && !c.lost)?.estimate;
      if (fix) r.aim = { ...r.aim, pos: fix.pos, course: fix.course, speed: fix.speed };
    }
    const cone = val(w, 'seekerCone', 45),
      range = val(w, 'seekerRange') * (torp ? NM : 1000);
    const visible = (x: Aim) =>
      slant(r, x) <= range && Math.abs(turnBetween(r.course, bearing(r.pos, x.pos))) <= cone;
    const position = w.seeker === 'position';
    const active = position || !!r.lock || distance(r.pos, r.aim.pos) <= (val(w, 'seekerOn') * NM || range);
    const candidates = this.world.units.filter(
      (u) =>
        u.status === 'active' &&
        u.side !== r.side &&
        u.side !== 'neutral' &&
        w.targets.includes(u.domain) &&
        (!w.seeker?.startsWith('passive') || u.sensors.radar !== 'off'),
    );
    const target =
      active && !position && !p
        ? candidates.filter(visible).sort((a, b) => distance(a.pos, r.aim.pos) - distance(b.pos, r.aim.pos))[0]
        : undefined;
    if (target) r.lock = target.id;
    if (
      w.seeker === 'semi-active radar' &&
      (owner.status !== 'active' ||
        owner.arms!.blind ||
        owner.sensors.radar !== 'full' ||
        owner.arms!.disabled.includes('illuminators'))
    ) {
      r.dead = true;
      return;
    }
    if (target && !r.lure) {
      for (const l of this.state.lures) {
        const x = weapons.get(l.weapon)!;
        if (l.side !== target.side || !w.seeker?.includes(x.against!) || !visible(l) || r.checked.includes(l.id))
          continue;
        r.checked.push(l.id);
        const signal = x.against === 'infrared' ? 10 * Math.log10(val(x, 'signal')) : val(x, 'signal');
        const baseline = torp ? (r.wire ? 154 : 148) : target.domain === 'surface' ? 35 : 5;
        if (signal + 8 * rng.gauss() > baseline + val(w, 'decoyRejection')) {
          r.lure = l.id;
          break;
        }
      }
    }
    const lure = this.state.lures.find((x) => x.id === r.lure);
    if (!lure) delete r.lure;
    const aim = lure ?? target ?? p ?? r.aim;
    const d = slant(r, aim),
      turn = torp ? val(w, 'homingTurn') : (val(w, 'maxLoad', 10) * 562) / r.speed;
    const intercept = point(aim, Math.min(d / r.speed, 60));
    const search = torp && active && !target && !lure && distance(r.pos, r.aim.pos) < 500;
    r.course += search ? val(w, 'searchTurn') : clamp(turnBetween(r.course, bearing(r.pos, intercept)), turn);
    const height = !torp && !target && !p && d > 3000 ? val(w, 'cruiseAltitude', aim.altitude) : aim.altitude;
    const dz = clamp(height - r.altitude, torp ? val(w, 'depthRate') : r.speed * 0.85);
    const step = Math.min(r.left, r.speed),
      flat = Math.sqrt(Math.max(0, step ** 2 - dz ** 2));
    const off = (turnBetween(r.course, bearing(r.pos, aim.pos)) * Math.PI) / 180;
    const along = Math.min(flat, Math.max(0, distance(r.pos, aim.pos) * Math.cos(off)));
    const miss = Math.hypot(
      distance(destination(r.pos, r.course, along), aim.pos),
      aim.altitude - r.altitude - dz,
    );
    const radius =
      val(w, 'lethalRadius', torp ? 20 : 10) + (aim.domain === 'surface' ? 45 : aim.domain === 'land' ? 120 : 0);
    const lock = position || target || lure || (p && visible(p));

    if (lock && miss < radius) {
      r.dead = true;
      if (
        lure ||
        rng.next() > val(w, 'reliability', 1) ||
        (!w.payload && Math.hypot(miss, rng.gauss() * val(w, 'guidanceError')) > radius)
      )
        return;
      if (w.payload) {
        const payload = weapons.get(w.payload)!;
        this.state.rounds.push({
          ...r,
          id: ++this.state.serial,
          weapon: w.payload,
          domain: 'torpedo',
          dead: false,
          pos: destination(aim.pos, 360 * rng.next(), Math.abs(rng.gauss() * val(w, 'guidanceError'))),
          altitude: -10,
          speed: speed(payload),
          left: val(payload, 'range') * NM,
          track: undefined,
          checked: [],
        });
      } else if (p) {
        p.dead = true;
        this.state.kills++;
        this.emit('combat', owner, owner.name + ': missile intercepted');
      } else {
        const hit = target ?? candidates.find((x) => slant(x, aim) < radius);
        if (hit) this.damage(hit, w);
      }
      return;
    }
    r.pos = destination(r.pos, r.course, flat);
    r.altitude += dz;
    r.left -= step;
    r.run += step;
    r.aim.pos = point(r.aim, 1);
    if (r.left <= 0 || (!torp && !p && !target && d < step)) r.dead = true;
  }
  step() {
    const time = this.world.time,
      s = this.state;
    for (const u of this.world.units) {
      const a = u.arms!;
      if (a.evasion && (!u.standing.selfDefence || time >= a.evasion.until)) delete a.evasion;
      if (u.aboard?.state === 'servicing') a.serviced = true;
      if (a.serviced && u.aboard?.state === 'ready') {
        a.serviced = false;
        if (a.kit !== 'empty' && !this.load(u, a.kit).ok) this.emit('combat', u, u.name + ': stores unavailable');
        const b = a.bays.find((b) => b.id === 'dispenser');
        if (b) b.load = { ...this.fit(u).dispensers };
      }
      if (u.status !== 'active' || !a.hits.length) continue;
      if (a.blind) u.sensors.radar = 'off';

      a.water += a.fire * 0.0005 + a.water * 0.0004;
      a.fire = Math.max(0, a.fire - 0.00015);
      if (a.water >= 1 || a.fire >= 1) {
        u.status = 'lost';
        this.emit('impact', u, u.name + ' lost to ' + (a.water >= 1 ? 'flooding' : 'fire'));
      }
    }
    this.salvo();
    s.lures = s.lures.filter((l) => l.expires > time);
    for (const r of [...s.rounds])
      if (!r.dead && !r.intercept) {
        for (const u of this.world.units)
          if (
            !r.dead &&
            u.status === 'active' &&
            u.side !== r.side &&
            u.side !== 'neutral' &&
            u.domain === r.aim.domain &&
            distance(u.pos, r.aim.pos) < 10000
          )
            this.defend(u, r, weapons.get(r.weapon)!);
      }
    for (const r of [...s.rounds].sort((a, b) => Number(!!b.intercept) - Number(!!a.intercept)))
      if (!r.dead) this.fly(r);
    s.rounds = s.rounds.filter((r) => !r.dead);
  }
}
