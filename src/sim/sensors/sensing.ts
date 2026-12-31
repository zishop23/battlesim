import type { Category, DataSheet, Domain, FittedSensor, Performance } from '../datasheet';
import type { Environment } from '../environment';
import type { EventKind } from '../events';
import { type LatLon, bearing, destination, distance, turnBetween, wrap360 } from '../geo';
import { KNOT, NM, clamp } from '../measure';
import { atPeriscopeDepth, submarineNoise } from '../movement/subsurface';
import { type Identity, type Method, Picture, type Report } from '../picture';
import { Rng } from '../rng';
import { type Side, type Unit, radiates } from '../unit';
import { type Budget, dbSum, excess, look, updateHold } from './detect';
import { hillsBetween, interceptBudget, radarBudget } from './radio';
import { type Listener, type Point3, activeBudget, ambientNoise, landBetween, passiveBudgets, soundPath } from './sound';

/** Side whose units go about their business and keep no picture. */
export const NEUTRAL: Side = 'neutral';

/** What one sensor on one unit knows about one target. Plain data. */
interface Contact {
  count: number; held: boolean; since: number; reported: number;
  /** Seconds from seeing it to the commander hearing of it. */
  delay: number;
  /** This operator's steady error in guessing range. */
  bias: number;
  /** Listening evidence so far, and whether the first judgement of it is wrong. */
  clue: number; mistaken: boolean;
  /** Own heading when a towed array first heard it; null once left and right are told apart. */
  axis: number | null;
}

/** So far below the threshold, dB, that no single look could find it. */
const HOPELESS = -15;
const PING_EVERY = 30, REPORT_EVERY = 20, SOUND_REACH = 75 * NM, ECHO_REACH = 40 * NM;
const ARRAY_ASTERN = 0.45 * NM, KEEL_NOISE_DEPTH = 6;
/** Strength lost outside a radar's main beam, dB. */
const SIDELOBE = 35;
const DELAY: Record<Method, [number, number]> = {
  radar: [4, 8], 'radar intercept': [20, 60], 'passive sonar': [20, 75], 'active sonar': [10, 30], 'ping heard': [10, 30],
  AIS: [2, 6], // straight from the receiver to the plot
};

const LOOK = { radar: 'radar', esm: 'intercept', sonar: 'listen', ais: 'receive' } as const;

interface Emitter { domain: Domain; category?: Category; country?: string; typeId?: string }

export interface SensingContext {
  signals?():import('../strikes').Signal[];
  interference?(u:Unit):number;
  units: Unit[]; time: number; env: Environment;
  performance(u: Unit): Performance;
  emit(kind: EventKind, side: Side, unitId: string, text: string, trackId?: number): void;
}

/** Runs every unit's sensors and passes what they see to their own side's picture. */
export class Sensing {
  readonly pictures = new Map<Side, Picture>();
  private holds = new Map<string, Contact>();
  /** Sensors that have ever held anything: the rest need no looking up. */
  private watching = new Set<string>();
  private dice = new Map<string, Rng>();
  private emitters = new Map<string, Emitter>();
  private others = new Map<Side, Unit[]>();

  constructor(private seed: number, sheets: DataSheet[], private ctx: SensingContext) {
    for (const s of sheets) for (const x of s.sensors) if (x.kind === 'radar') {
      // A warship's navigation radar is much like anyone's: it proves only that a ship is there.
      if (x.navigation && s.country !== 'civil') { this.emitters.set(x.name, { domain: s.domain }); continue; }
      // What an intercept of this radar proves: only what is true of every type that carries it.
      const e = this.emitters.get(x.name);
      if (!e) this.emitters.set(x.name, { domain: s.domain, category: s.category, country: s.country, ...(x.alsoFitted ? {} : { typeId: s.id }) });
      else {
        if (e.typeId !== s.id) delete e.typeId;
        if (e.category !== s.category) delete e.category;
        if (e.country !== s.country) delete e.country;
      }
    }
  }

  picture(side: Side): Picture {
    let p = this.pictures.get(side);
    if (!p) this.pictures.set(side, p = new Picture(side, (kind, unitId, text, trackId) => this.ctx.emit(kind, side, unitId, text, trackId)));
    return p;
  }

  /** Everything here that changes, for comparing runs. */
  state(): unknown {
    return {
      pictures: [...this.pictures].map(([s, p]) => [s, p.tracks, p.inbox]),
      holds: [...this.holds], dice: [...this.dice].map(([k, r]) => [k, r.state]),
    };
  }

  step(): void {
    const { units, time } = this.ctx;
    this.others.clear();
    units.forEach((u, i) => {
      if (u.status !== 'active' || !u.sensors) return;
      this.handleArray(u);
      if (u.side === NEUTRAL) return;
      const perf = this.ctx.performance(u), deep = u.domain === 'subsurface' && !atPeriscopeDepth(u, perf);
      for (const s of perf.sensors) {
        if (u.arms?.disabled.includes('sensor:' + s.sheet.id)) continue;
        if (deep && s.sheet.kind !== 'sonar') continue; // masts are down
        const every = Math.round(s.figures.get('lookTime'));
        if ((time + i) % every === 0) this[LOOK[s.sheet.kind]](u, s);
        if (s.sheet.kind === 'sonar' && u.sensors.pinging && s.figures.has('pingLevel') && (time + i) % PING_EVERY === 0) this.ping(u, s);
      }
    });
    for (const p of this.pictures.values()) p.step(time);
  }

  private rng(u: Unit): Rng {
    let r = this.dice.get(u.id);
    if (!r) this.dice.set(u.id, r = Rng.stream(this.seed, `senses:${u.id}`));
    return r;
  }

  private targets(side: Side): Unit[] {
    let t = this.others.get(side);
    if (!t) this.others.set(side, t = this.ctx.units.filter((x) => x.side !== side && x.status === 'active' && x.domain !== 'land'));
    return t;
  }

  /** Feeds one look into the operator's certainty. Returns the contact while it is held. */
  private judge(u: Unit, sensor: string, v: Pick<Unit,'id'>, seen: number, need: number, method: Method): Contact | null {
    const watch = `${u.id}|${sensor}`;
    if (seen <= 0 && !this.watching.has(watch)) return null;
    const key = `${watch}|${v.id}`;
    let h = this.holds.get(key);
    if (!h) {
      if (seen <= 0) return null;
      this.watching.add(watch);
      this.holds.set(key, h = { count: 0, held: false, since: 0, reported: -Infinity, delay: 0, bias: 0, clue: 0, mistaken: false, axis: null });
    }
    const change = updateHold(h, seen, need), time = this.ctx.time;
    if (change === 'gained') {
      const r = this.rng(u), [lo, hi] = DELAY[method];
      // A crew that lost it a moment ago keeps what it had already worked out.
      if (time - h.reported > 600) { h.bias = clamp(r.gauss() * 0.45, -0.9, 0.9); h.clue = 0; h.mistaken = r.next() < 0.1; h.since = time; }
      h.delay = Math.round(lo + (hi - lo) * r.next());
      h.axis = u.course;
    }
    if (!h.held && h.count === 0 && time - h.reported > 600) this.holds.delete(key);
    return h.held && seen > 0 ? h : null;
  }

  private send(u: Unit, v: Pick<Unit,'id'>, h: Contact, r: Omit<Report, 't' | 'due' | 'unitId' | 'truthId' | 'observerCourse'>): void {
    const t = this.ctx.time;
    h.reported = t;
    this.picture(u.side).receive({ t, due: t + h.delay, unitId: u.id, truthId: v.id, observerCourse: u.course, ...r });
  }

  /** A bearing with a guess at range from how strong it is, wrong in the same way until held a good while. (SUBSIM's reportBearing.) */
  private sendBearing(u: Unit, v: Unit, h: Contact, method: Method, from: LatLon, range: number, brg: number, sigma: number, identity: Identity, mirror?: number): void {
    const settled = Math.max(0.3, 1 - (this.ctx.time - h.since) / 1200), guess = Math.max(300, range * Math.exp(h.bias * settled));
    this.send(u, v, h, {
      method, from, bearing: wrap360(brg + sigma * this.rng(u).gauss()), sigma, range: guess, rangeError: 0.06 * NM + 0.45 * settled * guess, guess: true,
      identity, ...(mirror === undefined ? {} : { mirror: wrap360(mirror) }),
    });
  }

  // ---------- radar ----------

  private radar(u: Unit, s: FittedSensor): void {
    if (!radiates(u, s.sheet)) return;
    const f = s.figures, env = this.ctx.env, h1 = u.altitude + f.get('height'), reach = f.get('maxRange'), half = f.get('fieldOfView');
    const jam=this.ctx.interference?.(u)??0
    const signals=this.ctx.signals?.()??[]
    for (const v of [...this.targets(u.side), ...signals.filter(x=>x.side!==u.side)]) {
      if ((v.altitude < 0 && !('snorkelling' in v && v.snorkelling)) || !within(u.pos, v.pos, reach)) { this.judge(u, s.sheet.id, v, -1, 2, 'radar'); continue; }
      const range = Math.max(200, distance(u.pos, v.pos)), brg = bearing(u.pos, v.pos);
      if (range > reach || Math.abs(turnBetween(u.course, brg)) > half) { this.judge(u, s.sheet.id, v, -1, 2, 'radar'); continue; }
      const h2 = 'echo' in v?v.altitude:heightOf(v,this.ctx.performance(v)), back = bearing(v.pos, u.pos), aspect = Math.abs(turnBetween(v.course, back));
      const echo = 'echo' in v?v.echo:v.domain === 'subsurface' ? this.ctx.performance(v).signatures.get('mastEcho') : this.ctx.performance(v).signatures.at('radarCrossSection', aspect);
      const budget = radarBudget(env, {
        hz: f.get('frequency'), referenceRange: f.get('referenceRange'), beam: f.get('beamwidth'), cell: f.get('rangeCell'), clutterRejection: f.get('clutterRejection'),
      }, u.pos, h1, v.pos, h2, range, echo, v.speed * Math.cos(((v.course - back) * Math.PI) / 180));
      const clear = excess(budget)-jam;
      let seen = clear < HOPELESS ? -1 : look(clear, 4, this.rng(u));
      if (seen > 0 && hillsBetween(env, u.pos, h1, v.pos, h2, range)) seen = -1;
      const h = this.judge(u, s.sheet.id, v, seen, 2, 'radar');
      if (!h) continue;
      const r = this.rng(u), sigma = f.get('bearingError'), rangeError = f.get('rangeError');
      this.send(u, v, h, {
        method: 'radar', sensor:s.sheet.id, ...(v.domain==='air'?{echo:echo+Rng.stream(this.seed,'echo:'+u.id+':'+s.sheet.id+':'+this.ctx.time+':'+Math.round(brg)).gauss()*5}:{}), from: u.pos, bearing: wrap360(brg + sigma * r.gauss()), sigma, range: Math.max(100, range + rangeError * r.gauss()), rangeError, guess: false,
        ...(v.domain === 'air' && s.sheet.measuresHeight ? { altitude: Math.max(0, v.altitude + range * 0.004 * r.gauss()) } : {}),
        identity: { level: 1, domain: v.domain === 'air' ? 'air' : 'surface' }, // a mast is only something small on the water
      });
    }
  }

  // ---------- radar intercept ----------

  private intercept(u: Unit, s: FittedSensor): void {
    const f = s.figures, env = this.ctx.env, h1 = u.altitude + f.get('height'), time = this.ctx.time;
    for (const v of this.targets(u.side)) {
      let best = -Infinity, name = '';
      const range = v.sensors.radar !== 'off' && within(u.pos, v.pos, 1000e3) ? distance(u.pos, v.pos) : Infinity;
      if (range < 1000e3) {
        const away = Math.abs(turnBetween(v.course, bearing(v.pos, u.pos)));
        for (const x of this.ctx.performance(v).sensors) {
          if (!radiates(v, x.sheet)) continue;
          const e = x.figures, h2 = v.altitude + e.get('height'), side = away > e.get('fieldOfView') ? SIDELOBE : 0;
          const got = excess(interceptBudget(env, v.pos, h2, u.pos, h1, range, e.get('frequency'), e.get('power') - side, f.get('sensitivity')));
          if (got > best && !(got > 0 && hillsBetween(env, u.pos, h1, v.pos, h2, range))) { best = got; name = x.sheet.name; }
        }
      }
      const seen = best < HOPELESS ? -1 : look(best, 3, this.rng(u)), h = this.judge(u, s.sheet.id, v, seen, 2, 'radar intercept');
      if (!h || time - h.reported < REPORT_EVERY) continue;
      const known = this.emitters.get(name)!, held = time - h.since;
      const identity: Identity = { level: 1, domain: known.domain };
      if (held >= 20 && known.category) { identity.level = 2; identity.category = known.category; if (known.country) identity.country = known.country; }
      if (held >= 60 && known.typeId) { identity.level = 3; identity.typeId = known.typeId; }
      this.sendBearing(u, v, h, 'radar intercept', u.pos, range, bearing(u.pos, v.pos), f.get('bearingError'), identity);
    }
  }

  // ---------- AIS ----------

  /** Hears ships broadcasting who and where they are: one short VHF message, blocked by hills and the horizon. */
  private receive(u: Unit, s: FittedSensor): void {
    const f = s.figures, env = this.ctx.env, h1 = u.altitude + f.get('height');
    for (const v of this.targets(u.side)) {
      let seen = -1;
      const range = v.sensors.ais && within(u.pos, v.pos, 1000e3) ? Math.max(50, distance(u.pos, v.pos)) : Infinity;
      if (range < 1000e3) {
        const set = this.ctx.performance(v).sensors.find((x) => x.sheet.kind === 'ais')!.figures, h2 = v.altitude + set.get('height');
        const clear = excess(interceptBudget(env, v.pos, h2, u.pos, h1, range, set.get('frequency'), set.get('power'), f.get('sensitivity')));
        if (clear > HOPELESS) seen = look(clear, 3, this.rng(u));
        if (seen > 0 && hillsBetween(env, u.pos, h1, v.pos, h2, range)) seen = -1;
      }
      const h = this.judge(u, s.sheet.id, v, seen, 1, 'AIS');
      if (!h) continue;
      const r = this.rng(u), sheet = this.ctx.performance(v).sheet, error = f.get('positionError'), sigma = (Math.atan(error / range) * 180) / Math.PI;
      const civil = sheet.country === 'civil', identity: Identity = { level: civil ? 3 : 2, domain: v.domain, category: sheet.category, country: sheet.country };
      if (civil) Object.assign(identity, { typeId: sheet.id, name: v.name }); // a warship gives only its flag
      this.send(u, v, h, {
        method: 'AIS', from: u.pos, bearing: wrap360(bearing(u.pos, v.pos) + sigma * r.gauss()), sigma, range: Math.max(10, range + error * r.gauss()), rangeError: error, guess: false,
        motion: { course: v.course, speed: v.speed }, identity,
      });
    }
  }

  // ---------- sonar ----------

  /** Where this sonar is and how well it hears, or null if it is not in the water. */
  private ears(u: Unit, s: FittedSensor): { at: Point3; ear: Listener } | null {
    const f = s.figures, env = this.ctx.env, knots = u.speed / KNOT;
    let at: Point3, self = f.get('selfNoise') + f.get('selfNoiseSlope') * Math.log10(Math.max(knots, 5) / 10);
    if (s.sheet.mount === 'towed') {
      if (u.sensors!.array !== 'out') return null;
      const pos = destination(u.pos, u.course + 180, ARRAY_ASTERN), layer = env.layer(pos);
      at = { pos, depth: u.domain === 'subsurface' ? Math.max(-u.altitude, Math.min(-u.altitude + 25, env.waterDepth(pos) - 8)) : Math.max(10, Math.min(layer ? layer + 60 : 80, env.waterDepth(pos) - 15, f.get('depth'))) };
      if (knots > 12) self += 2.5 * (knots - 12); // water rushing over the cable
    } else at = { pos: u.pos, depth: Math.max(f.get('depth'), -u.altitude) };
    return { at, ear: { gain: f.get('gain'), hz: f.get('listenFrequency'), noise: dbSum(ambientNoise(env, at), self), tonePenalty: s.sheet.mount === 'towed' ? 0 : 6 } };
  }

  private deaf(u: Unit, s: FittedSensor, brg: number): boolean {
    const off = Math.abs(turnBetween(u.course, brg));
    return off < s.figures.get('blindAhead') || off > 180 - s.figures.get('blindAstern');
  }

  private listen(u: Unit, s: FittedSensor): void {
    const near = this.targets(u.side).filter((v) => {
      if (v.domain === 'air' || v.domain === 'land') return false;
      if (within(u.pos, v.pos, SOUND_REACH)) return true;
      this.judge(u, s.sheet.id, v, -1, 3, 'passive sonar');
      return false;
    });
    const e = near.length ? this.ears(u, s) : null, env = this.ctx.env, f = s.figures;
    if (!e) return;
    const beam = f.get('beamwidth'), rng = this.rng(u);
    const budgets = (v: Unit) => {
      const p = this.ctx.performance(v).signatures;
      return passiveBudgets(env, soundOf(v), v.domain === 'subsurface' ? submarineNoise(v, this.ctx.performance(v)) : p.at('noise', v.speed), p.get('toneStrength'), e.at, e.ear);
    };
    for (const v of near) {
      const brg = bearing(e.at.pos, v.pos);
      let seen = -1, pull = 0;
      const b = this.deaf(u, s, brg) ? null : budgets(v);
      if (b && Math.max(excess(b.broadband), excess(b.narrowband)) > HOPELESS) {
        // A louder ship close to the same bearing drowns it out, and draws the bearing toward itself.
        let noise = b.broadband.noise, loudest = b.broadband.signal - b.broadband.loss - 3;
        for (const o of this.ctx.units) {
          if (o === u || o === v || o.domain === 'air' || o.domain === 'land' || o.status !== 'active' || !within(e.at.pos, o.pos, SOUND_REACH)) continue;
          const off = turnBetween(brg, bearing(e.at.pos, o.pos));
          if (Math.abs(off) >= beam) continue;
          const other = budgets(o).broadband, heard = other.signal - other.loss;
          noise = dbSum(noise, heard - 3);
          if (heard > loudest) { loudest = heard; pull = 0.4 * off; }
        }
        const wide = look(excess({ ...b.broadband, noise }), 2.5, rng), narrow = look(excess(b.narrowband), 2.5, rng);
        if (narrow > wide) pull = 0;
        seen = Math.max(wide, narrow);
        if (seen > 0 && landBetween(env, e.at.pos, v.pos)) seen = -1;
      }
      const h = this.judge(u, s.sheet.id, v, seen, 3, 'passive sonar');
      if (!h) continue;
      h.clue += 2 * seen;
      if (s.sheet.mount !== 'towed' || (h.axis !== null && Math.abs(turnBetween(h.axis, u.course)) > 25)) h.axis = null;
      if (this.ctx.time - h.reported < REPORT_EVERY) continue;
      const sigma = f.get('bearingError') * (1 + Math.max(0, 8 - seen) / 4), sheet = this.ctx.performance(v).sheet;
      const identity: Identity = { level: h.clue > 60 ? 1 : 0, domain: 'surface' };
      if (h.clue > 750) Object.assign(identity, { level: 3, domain: v.domain, category: sheet.category, country: sheet.country, typeId: sheet.id });
      else if (h.clue > 260) {
        const category = !h.mistaken ? sheet.category : sheet.category === 'warship' ? 'merchant ship' : 'warship';
        Object.assign(identity, { level: 2, category, domain: category === 'submarine' ? 'subsurface' : 'surface' });
      }
      this.sendBearing(u, v, h, 'passive sonar', e.at.pos, distance(e.at.pos, v.pos), brg + pull, sigma, identity, h.axis === null ? undefined : 2 * u.course - brg);
    }
  }

  private ping(u: Unit, s: FittedSensor): void {
    const e = this.ears(u, s), env = this.ctx.env, f = s.figures, rng = this.rng(u);
    if (!e) return;
    const level = f.get('pingLevel'), hz = f.get('pingFrequency');
    for (const v of this.targets(u.side)) {
      if (v.domain === 'air' || !within(e.at.pos, v.pos, SOUND_REACH)) continue;
      const brg = bearing(e.at.pos, v.pos), range = distance(e.at.pos, v.pos), at = soundOf(v);
      if (range < ECHO_REACH && !this.deaf(u, s, brg)) {
        const aspect = Math.abs(turnBetween(v.course, bearing(v.pos, e.at.pos)));
        const echo = this.ctx.performance(v).signatures.at('sonarEcho', aspect);
        let seen = look(excess(activeBudget(env, e.at, level, hz, at, echo, e.ear.gain, e.ear.noise)), 3, rng);
        if (seen > 0 && landBetween(env, e.at.pos, v.pos)) seen = -1;
        const h = this.judge(u, `${s.sheet.id}:echo`, v, seen, 1, 'active sonar');
        if (h) {
          const error = 0.04 * NM + 0.015 * range, sigma = Math.max(0.5, (error / range) * 57.3);
          this.send(u, v, h, {
            method: 'active sonar', from: e.at.pos, bearing: wrap360(brg + sigma * rng.gauss()), sigma, range: Math.max(50, range + error * rng.gauss()), rangeError: error, guess: false,
            identity: { level: 1, domain: 'surface' },
          });
        }
      }
      this.hearPing(u, v, level, hz);
    }
  }

  /** Anyone else with a sonar in the water hears the ping much further off than its echo carries. */
  private hearPing(pinger: Unit, v: Unit, level: number, hz: number): void {
    if (v.side === NEUTRAL) return;
    for (const s of this.ctx.performance(v).sensors) {
      if (s.sheet.kind !== 'sonar') continue;
      const e = this.ears(v, s);
      if (!e || this.deaf(v, s, bearing(e.at.pos, pinger.pos))) continue;
      const budget: Budget = { signal: level, loss: soundPath(this.ctx.env, soundOf(pinger), e.at, hz).loss, noise: e.ear.noise, quality: e.ear.gain - 6 };
      const seen = look(excess(budget), 2, this.rng(v));
      if (seen <= 0 || landBetween(this.ctx.env, e.at.pos, pinger.pos)) continue;
      const before = this.holds.get(`${v.id}|ping|${pinger.id}`)?.reported ?? -Infinity;
      const h = this.judge(v, 'ping', pinger, seen, 1, 'ping heard');
      if (!h) return;
      const brg = bearing(e.at.pos, pinger.pos);
      if (this.ctx.time - before > 600) this.ctx.emit('pingHeard', v.side, v.id, `${v.name} hears active sonar, bearing ${String(Math.round(brg) % 360).padStart(3, '0')}°.`);
      this.sendBearing(v, pinger, h, 'ping heard', e.at.pos, distance(e.at.pos, pinger.pos), brg, 2, { level: 2, domain: pinger.domain, category: this.ctx.performance(pinger).sheet.category });
      return;
    }
  }

  private handleArray(u: Unit): void {
    const s = u.sensors!;
    if (this.ctx.time < s.arrayReady) return;
    if (s.array === 'streaming') { s.array = 'out'; this.ctx.emit('sensorReady', u.side, u.id, `${u.name}: towed array streamed and listening.`); }
    if (s.array === 'recovering') { s.array = 'stowed'; this.ctx.emit('sensorReady', u.side, u.id, `${u.name}: towed array recovered.`); }
  }
}

const soundOf = (v: Unit): Point3 => ({ pos: v.pos, depth: v.altitude < 0 ? -v.altitude : KEEL_NOISE_DEPTH });
const heightOf = (v: Unit, p: Performance): number => (v.domain === 'air' ? Math.max(1, v.altitude) : v.domain === 'subsurface' ? 1.5 : p.get('mastHeight'));

/** A quick test that rules out most pairs without trigonometry on the sphere. */
function within(a: LatLon, b: LatLon, reach: number): boolean {
  const n = Math.abs(a.lat - b.lat) * 111195;
  if (n > reach * 1.01) return false;
  const e = Math.abs(a.lon - b.lon) * 111195 * Math.cos((Math.max(Math.abs(a.lat), Math.abs(b.lat)) * Math.PI) / 180);
  return e < reach * 1.01;
}
