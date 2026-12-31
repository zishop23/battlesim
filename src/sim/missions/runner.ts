import type { Level, EventKind } from '../events';
import { distance } from '../geo';
import { KNOT, NM } from '../measure';
import { ORBIT } from '../movement/station';
import { descentDistance, loiterSpeed } from '../movement/air';
import type { Order, OrderResult } from '../orders';
import type { Side, Unit } from '../unit';
import { JOIN_RANGE } from '../refuel';
import { type Course, ON_TIME, type PlanContext, aimPoint, cornerCut, layPath, limits, makePlan, pack, pointName, speedFor, turnRadius, wayHome } from './plan';
import { type Group, type Member, type Mission, type MissionSpec, type PathPoint, type PlanOrder, resolveTime } from './types';

export interface RunnerContext {
  readonly time: number;
  release(m:Mission,u:Unit,index:number):void;
  plan(side: Side): PlanContext;
  unit(id: string): Unit | undefined;
  /** Gives a unit an ordinary order on the mission's behalf: checked like the player's, but neither logged nor reported. */
  order(m: Mission | undefined, unitId: string, order: Order): OrderResult;
  emit(kind: EventKind, u: Unit, text: string, level?: Level): void;
  /** A simulated second as a clock time. */
  say(seconds: number): string;
}

const LOOK_EVERY = 10, TARGET_EVERY = 60;
const NAMES = { transit: 'Transit', patrol: 'Patrol', search: 'Search', escort: 'Escort', strike: 'Strike', tanker: 'Tanker' } as const;
/** Where wingmen fly and escorts sail: degrees off the leader's bow, and which ring out. */
const PLACES = [[-120, 1], [120, 1], [-60, 1], [60, 1], [180, 1], [0, 1], [-120, 2], [120, 2], [-60, 2], [60, 2]] as const;
const SPACING = { surface: 2.5 * NM, subsurface: 3 * NM, air: 1 * NM, land: 0 } as const;

/**
 * Carries missions out by giving ordinary orders, through the same door as the player's. It holds
 * no initiative of its own: every order follows from what the player's plan asked for.
 */
export class Missions {
  readonly all: Mission[] = [];
  readonly groups: Group[] = [];
  readonly hHour: Record<Side, number | null> = {};
  private nextId = 1;

  constructor(private ctx: RunnerContext) {}

  /** The mission a unit is on now, if any. */
  of(unitId: string): { mission: Mission; member: Member } | null {
    for (const mission of this.all) {
      if (mission.status !== 'waiting' && mission.status !== 'running') continue;
      const member = mission.members.find((x) => x.unitId === unitId && x.state !== 'out');
      if (member) return { mission, member };
    }
    return null;
  }

  /** The unit the rest keep formation on. */
  leader(m: Mission): { unit: Unit; member: Member } | null {
    for (const member of m.members) {
      if (member.state !== 'on' && member.state !== 'steered') continue;
      const unit = this.ctx.unit(member.unitId);
      if (unit) return { unit, member };
    }
    return null;
  }

  // ---------- orders about plans ----------

  issue(side: Side, o: PlanOrder): OrderResult {
    const no = (reason: string): OrderResult => ({ ok: false, reason });
    const mine = (id: string) => { const u = this.ctx.unit(id); return u && u.side === side ? u : undefined; };
    switch (o.type) {
      case 'group': {
        const ids = [...new Set(o.unitIds)];
        if (ids.length < 2) return no('a group needs at least two units');
        if (ids.some((id) => { const x = mine(id); return !x || x.status === 'lost' || x.domain === 'land'; })) return no('a group can only hold your own units that can move');
        for (const g of this.groups) if (g.side === side) g.unitIds = g.unitIds.filter((id) => !ids.includes(id));
        this.tidyGroups();
        this.groups.push({ id: this.nextId++, side, name: o.name.trim() || 'Group', unitIds: ids });
        return { ok: true };
      }
      case 'disband': {
        const i = this.groups.findIndex((g) => g.id === o.groupId && g.side === side);
        if (i < 0) return no('no such group');
        this.groups.splice(i, 1);
        return { ok: true };
      }
      case 'hHour': {
        if (o.at !== null && !Number.isFinite(o.at)) return no('the time is invalid');
        const active = this.all.filter((m) => m.side === side && (m.status === 'waiting' || m.status === 'running'));
        if (o.at === null && active.some((m) => usesH(m))) return no('a mission is timed against H-hour');
        const moved = (o.at ?? 0) - (this.hHour[side] ?? o.at ?? 0);
        this.hHour[side] = o.at;
        for (const m of active) {
          if (moved && usesH(m)) for (const x of m.meetings) if (m.refuelling?.index !== x.index) { x.start += moved; x.end += moved; }
          m.missed = []; m.doubt = 0; }
        return { ok: true };
      }
      case 'mission': {
        const plan = makePlan(this.ctx.plan(side), o.spec, this.ctx.say), wrong = plan.problems.find((p) => p.level === 'error');
        if (wrong) return no(wrong.text);
        const ids = [...new Set(o.spec.unitIds)].filter((id) => { const x = mine(id); return x?.status === 'active' || x?.status === 'landed'; });
        for (const id of ids) this.leave(id);
        const id = this.nextId++, spec = JSON.parse(JSON.stringify(o.spec)) as MissionSpec;
        const m: Mission = {
          id, side, name: spec.name?.trim() || `${NAMES[spec.kind]} ${this.all.filter((x) => x.side === side).length + 1}`, spec, status: 'waiting', members: ids.map((unitId) => ({ unitId, state: 'on' })),
          path: [], loopFrom: null, next: 0, holding: false, passed: [], home: null, height: 0, arrivals: [], missed: [], doubt: 0,
          manual: { speed: false, altitude: false }, meetings: plan.meetings, refuelling: null, serving: false, startedAt: null, endedAt: null,
        };
        this.all.push(m);
        if (plan.start <= this.ctx.time && this.airborne(m)) this.begin(m);
        else if (plan.start <= this.ctx.time) this.ctx.emit('missionStarted', mine(ids[0]!)!, `${m.name}: taking off first.`);
        else this.ctx.emit('missionStarted', mine(ids[0]!)!, `${m.name}: planned, starts at ${this.ctx.say(plan.start)}.`);
        return { ok: true };
      }
      case 'cancel': {
        const m = this.all.find((x) => x.id === o.missionId && x.side === side);
        if (!m || (m.status !== 'waiting' && m.status !== 'running')) return no('that mission is not under way');
        const units = this.present(m), running = m.status === 'running';
        m.status = 'cancelled'; m.endedAt = this.ctx.time;
        if (running) for (const { unit, member } of units) if (member.state !== 'steered') this.ctx.order(m, unit.id, { type: 'stop' });
        if (units[0]) this.ctx.emit('order', units[0].unit, `${m.name} cancelled.`);
        return { ok: true };
      }
      case 'resume': {
        const u = mine(o.unitId), at = u && this.of(u.id);
        if (!u || !at || at.member.state !== 'steered' || at.mission.status !== 'running') return no('that unit has no mission to go back to');
        at.member.state = 'on';
        at.mission.manual = { speed: false, altitude: false };
        at.mission.serving = false; // a tanker flies back to its station first
        if (at.mission.refuelling) this.ctx.order(at.mission, u.id, { type: 'refuel', tankerId: at.mission.refuelling.tankerId, upTo: at.mission.refuelling.upTo });
        else if (this.leader(at.mission)!.unit === u && !this.escorting(at.mission)) this.drive(at.mission, true); else this.formUp(at.mission);
        this.ctx.emit('order', u, `${u.name} goes back to ${at.mission.name}.`);
        return { ok: true };
      }
    }
  }

  /** The player has ordered a unit directly. A new heading overrides the leg; a speed or height lasts until the next waypoint. */
  overridden(u: Unit, order: Order): void {
    const at = this.of(u.id);
    if (!at || at.mission.status !== 'running') return;
    const { mission: m, member } = at, leads = this.leader(m)?.unit === u && !this.escorting(m);
    if (order.type === 'speed' || order.type === 'altitude') {
      if (member.state === 'on' && leads) { m.manual[order.type] = true; return; }
    } else if (order.type !== 'course' && order.type !== 'steer' && order.type !== 'route' && order.type !== 'station' && order.type !== 'stop' && order.type !== 'land' && order.type !== 'refuel') return;
    if (member.state === 'returning') { member.state = 'out'; return; }
    if (member.state !== 'steered') { member.state = 'steered'; if (leads) m.holding = false; }
  }

  // ---------- running ----------

  step(): void {
    if (this.ctx.time % LOOK_EVERY === 0 && this.groups.some((g) => g.unitIds.some((id) => this.ctx.unit(id)?.status === 'lost'))) {
      for (const g of this.groups) g.unitIds = g.unitIds.filter((id) => this.ctx.unit(id)?.status !== 'lost');
      this.tidyGroups();
    }
    for (const m of this.all) {
      if (m.status === 'waiting') {
        const start = resolveTime(m.spec.start, this.hHour[m.side] ?? null);
        if (!this.present(m).length) { m.status = 'cancelled'; m.endedAt = this.ctx.time; } else if ((start === null || start <= this.ctx.time) && this.airborne(m)) this.begin(m);
      } else if (m.status === 'running') this.advance(m);
    }
  }

  private present(m: Mission): { unit: Unit; member: Member }[] {
    return m.members.flatMap((member) => {
      const unit = this.ctx.unit(member.unitId);
      return member.state !== 'out' && unit ? [{ unit, member }] : [];
    });
  }

  private escorting = (m: Mission): boolean => m.spec.kind === 'escort' && !m.path.length;

  /** Sends up any that are still at a base; true once none are. */
  private airborne(m: Mission): boolean {
    if(m.spec.kind==='escort'&&m.spec.escort&&this.ctx.unit(m.spec.escortId!)?.status==='landed'){
      if(m.spec.finish&&this.ctx.time>=resolveTime(m.spec.finish,this.hHour[m.side]??null)!)m.status='cancelled'
      return false
    }
    let up = true;
    for (const { unit } of this.present(m)) if (unit.status === 'landed') { up = false; if (unit.aboard?.state === 'ready') this.ctx.order(m, unit.id, { type: 'launch' }); }
    return up;
  }

  /** Fuel is down to what the way back needs: the unit leaves its mission and lands. */
  sendHome(u: Unit): void {
    const at = this.of(u.id), m = at?.mission, before = m && this.leader(m)?.unit.id;
    if (at) at.member.state = 'returning';
    this.ctx.order(m, u.id, { type: 'land' });
    if (m && m.status === 'running' && this.leader(m)?.unit.id !== before) this.newLead(m);
  }

  private begin(m: Mission): void {
    this.drop(m);
    const lead = this.leader(m)?.unit;
    if (!lead) { m.status = 'cancelled'; m.endedAt = this.ctx.time; return; }
    const { spec } = m;
    m.status = 'running'; m.startedAt = this.ctx.time;
    m.home = { ...(spec.returnTo ?? lead.pos) };
    m.height = spec.altitude ?? lead.orderedAltitude;
    if (spec.kind !== 'escort') Object.assign(m, layPath(this.ctx.plan(m.side), spec, lead.pos, lead.domain === 'air'));
    m.path = m.path.map((p) => ({ ...p }));
    for (const { unit } of this.present(m)) {
      if (spec.emissions) this.ctx.order(m, unit.id, { type: 'emissions', state: spec.emissions });
      if (spec.weapons) this.ctx.order(m, unit.id, { type: 'standing', weapons: spec.weapons });
      if (spec.kind === 'escort' && spec.altitude !== undefined && unit.domain === 'air') this.ctx.order(m, unit.id, { type: 'altitude', altitude: spec.altitude });
    }
    this.ctx.emit('missionStarted', lead, `${m.name} has started.`);
    this.formUp(m);
    if (m.path.length) this.drive(m, true);
  }

  /** Gives everyone but the leader a place to keep; on an escort, everyone, around the unit they guard. */
  private formUp(m: Mission): void {
    const lead = this.leader(m)?.unit;
    if (!lead) return;
    const centre = this.escorting(m) ? m.spec.escortId! : lead.id;
    let n = 0;
    for (const { unit, member } of this.present(m)) {
      if (unit.id === centre || member.state === 'returning') continue;
      const [angle, ring] = PLACES[n++ % PLACES.length]!;
      if (member.state !== 'on') continue;
      const e=this.escorting(m)?m.spec.escort:undefined
      this.ctx.order(m, unit.id, { type:'station',leadId:centre,angle:e?.angle??angle,distance:e?.distance??ring*SPACING[unit.domain] });
    }
  }

  /** Strikes lost units off, and hands the lead on if it was theirs. */
  private drop(m: Mission): void {
    const before = this.leader(m)?.unit.id;
    for (const x of m.members) if (x.state !== 'out' && this.ctx.unit(x.unitId)?.status !== 'active') x.state = 'out';
    if (m.status === 'running' && this.leader(m)?.unit.id !== before) this.newLead(m);
  }

  private newLead(m: Mission): void {
    m.holding = false; m.manual = { speed: false, altitude: false }; m.serving = false;
    if (!this.leader(m) || m.refuelling) return; // each finishes refuelling first
    this.formUp(m);
    if (m.path.length && this.leader(m)!.member.state === 'on') this.drive(m, true);
  }

  private advance(m: Mission): void {
    const { time } = this.ctx, look = (time + m.id) % LOOK_EVERY === 0;
    this.drop(m);
    for (const x of this.present(m)) if (x.member.state === 'returning') this.checkHome(m, x.unit, x.member);
    if (look) this.checkConditions(m);
    const lead = this.leader(m);
    if (!lead) {
      if (!this.present(m).length) { m.status = 'complete'; m.endedAt = time; }
      return;
    }
    const finish = resolveTime(m.spec.finish, this.hHour[m.side] ?? null);
    if (finish !== null && time >= finish && (this.escorting(m) || m.loopFrom !== null)) { this.wrapUp(m, lead.unit); return; }
    if (m.serving) { if (finish !== null && time >= finish) this.wrapUp(m, lead.unit); return; }
    if (m.refuelling) { this.refuelled(m, lead.unit); return; }
    if (this.escorting(m)) {
      const guarded = this.ctx.unit(m.spec.escortId!);
      if (guarded?.status !== 'active') {
        this.ctx.emit('missionComplete', lead.unit, `${m.name}: ${guarded?.name ?? 'the escorted unit'} is lost.`, 'alert');
        this.wrapUp(m, lead.unit);
      }
      return;
    }
    if (lead.member.state === 'on' && !m.holding && this.follow(m, lead.unit)) return;
    if (m.refuelling) return; // just handed over to the tanker
    if (look) {
      if (m.spec.target?.trackId !== undefined && (time + m.id) % TARGET_EVERY < LOOK_EVERY) this.retarget(m, lead);
      this.drive(m, false);
    }
    if (lead.member.state === 'on' && lead.unit.domain === 'air' && !m.manual.altitude) this.height(m, lead.unit);
  }

  /** Notes points as they are passed. True once the mission is over. */
  private follow(m: Mission, u: Unit): boolean {
    const last = m.path.length - 1;
    if (u.nav.kind === 'route') {
      if (u.nav.next === m.next) return false;
      const to = u.nav.next; // passing a tanker meeting changes the unit's orders
      for (let i = m.next; i !== to; i = i === last ? m.loopFrom ?? 0 : i + 1) this.pass(m, u, i);
      m.next = to;
      if (!m.refuelling) this.drive(m, true);
      return false;
    }
    const near = distance(u.pos, m.path[m.next]!) < (u.domain === 'air' ? 1500 : 200);
    if (m.next === last && near) {
      this.pass(m, u, last);
      if (m.path[last]!.role === 'station') this.serve(m, u); else if (!m.refuelling) this.wrapUp(m, u);
      return true;
    }
    this.leader(m)!.member.state = 'steered'; // stopped short, by shoal water for instance; the mover has said so
    return false;
  }

  private pass(m: Mission, u: Unit, i: number): void {
    const at = m.path[i]!, required = resolveTime(at.time, this.hHour[m.side] ?? null), prev = m.path[i - 1] ?? m.passed[m.passed.length - 1], next = m.path[i + 1];
    // The point counts as passed halfway round the turn, a few seconds from now; nobody turns at a tanker meeting.
    const cut = prev && next && !at.refuel ? cornerCut(turnRadius(pack([u], this.ctx.plan(m.side).performance), u.speed), prev, at, next) : 0;
    const actual = this.ctx.time + (next && u.speed > 1 ? Math.max(0, distance(u.pos, at) - cut) / u.speed : 0);
    m.manual = { speed: false, altitude: false }; m.doubt = 0;
    if (at.role === 'way') m.passed.push({ lat: at.lat, lon: at.lon });
    if (required !== null) {
      m.arrivals.push({ index: i, required, actual });
      const off = Math.round(actual - required);
      this.ctx.emit('waypoint', u, `${m.name}: ${u.name} reached ${pointName(at, i)} at ${this.ctx.say(actual)}, ${Math.abs(off) < 2 ? 'on time' : lateness(off)}.`);
      delete at.time;
    }
    if (at.release&&!at.release.at&&at.role==='way') this.ctx.release(m,u,i);
    if (at.refuel) this.refuel(m, u, i, at.refuel);
    if (at.role === 'target') this.ctx.emit('overTarget', u, `${m.name}: ${u.name} is at the target.`);
  }

  /** A tanker at its station: circles at the speed and height for refuelling until its time is up. */
  private serve(m: Mission, u: Unit): void {
    m.serving = true;
    const t = this.ctx.plan(m.side).performance(u).tanker!;
    this.ctx.order(m, u.id, { type: 'stop' });
    this.ctx.order(m, u.id, { type: 'altitude', altitude: m.path[m.next]!.altitude! });
    this.ctx.order(m, u.id, { type: 'speed', speed: t.get('speed') });
    this.ctx.emit('tankerOnStation', u, `${m.name}: ${u.name} is on station.`);
  }

  /** At a tanker meeting: everyone goes to the tanker, which may still be some way off. */
  private refuel(m: Mission, u: Unit, index: number, { tankerId, upTo = 1 }: NonNullable<PathPoint['refuel']>): void {
    const all = this.present(m).filter((x) => x.member.state === 'on').map((x) => x.unit), tanker = this.ctx.unit(tankerId);
    const refused = all.map((x) => this.ctx.order(m, x.id, { type: 'refuel', tankerId, upTo })).find((r) => !r.ok);
    m.refuelling = { index, tankerId, upTo };
    if (refused && !refused.ok) this.ctx.emit('refuelFailed', u, `${m.name}: no fuel at ${pointName(m.path[index], index)}, ${refused.reason}.`);
    else if (distance(u.pos, tanker!.pos) > JOIN_RANGE) this.ctx.emit('refuelFailed', u, `${m.name}: ${tanker!.name} is not at ${pointName(m.path[index], index)} but ${Math.round(distance(u.pos, tanker!.pos) / NM)} nm away. Waiting for it.`);
  }

  /** Once nobody is still at the tanker, the mission goes on. */
  private refuelled(m: Mission, lead: Unit): void {
    const all = this.present(m).filter((x) => x.member.state === 'on').map((x) => x.unit);
    if (all.some((u) => u.nav.kind === 'refuel')) return;
    const { index } = m.refuelling!, { performance } = this.ctx.plan(m.side);
    m.refuelling = null; m.meetings = m.meetings.filter((x) => x.index !== index);
    if (all.length) this.ctx.emit('refuelled', lead, `${m.name}: refuelling is over, lowest fuel ${Math.round(100 * Math.min(...all.map((u) => u.fuel / performance(u).get('fuelCapacity'))))}%.`);
    if (index === m.path.length - 1 && m.loopFrom === null) { this.wrapUp(m, lead); return; }
    this.formUp(m);
    this.drive(m, true);
  }

  /** Metres to the tanker this aircraft is due to meet next, or null if there is none to count on. */
  tankerAhead(u: Unit): number | null {
    const flying = (id: string) => { const t = this.ctx.unit(id); return t?.status === 'active' && t.nav.kind !== 'land' ? t : null; };
    if (u.nav.kind === 'refuel') { const t = flying(u.nav.tankerId), d = t ? distance(u.pos, t.pos) : Infinity; return d < JOIN_RANGE ? d : null; }
    const at = this.of(u.id);
    if (!at || at.mission.status !== 'running' || at.member.state !== 'on') return null;
    const { path, next } = at.mission, i = path.findIndex((p, k) => k >= next && p.refuel);
    if (i < 0) return null;
    const { tankerId } = path[i]!.refuel!;
    if (!flying(tankerId) && !(this.ctx.unit(tankerId)?.status === 'landed' && this.of(tankerId)?.mission.spec.kind === 'tanker')) return null;
    return path.slice(next, i + 1).reduce((s, p, k) => s + distance(k ? path[next + k - 1]! : u.pos, p), 0);
  }

  /**
   * Sets the leader's speed for the next required time, holds it back if it would be early, and
   * says so when the time can no longer be met. `fresh` when a new stretch begins.
   */
  private drive(m: Mission, fresh: boolean): void {
    const lead = this.leader(m);
    if (!lead || m.status !== 'running' || !m.path.length) return;
    const u = lead.unit, air = u.domain === 'air', on = lead.member.state === 'on', plan = this.ctx.plan(m.side);
    const p = pack([u, ...this.present(m).filter((x) => x.member.state === 'on' && x.unit !== u).map((x) => x.unit)], plan.performance);
    let j = m.next;
    while (j < m.path.length && !m.path[j]!.time && !m.path[j]!.refuel) j++;
    const timed = !!m.path[j]?.time, stop = Math.min(j, m.path.length - 1);
    const lim = limits(p, air ? [u.altitude, ...m.path.slice(m.next, stop + 1).map((x) => x.altitude ?? m.height)] : []);
    const go = (speed: number) => {
      if (m.holding || fresh) {
        m.holding = false;
        const points = m.path.map((x) => ({ lat: x.lat, lon: x.lon }));
        this.ctx.order(m, u.id, { type: 'route', points, from: m.next, ...(m.loopFrom === null ? {} : { loopFrom: m.loopFrom }) });
      }
      if (!m.manual.speed && Math.abs(speed - u.orderedSpeed) > 0.05) this.ctx.order(m, u.id, { type: 'speed', speed });
    };
    const usual = Math.min(lim.max, Math.max(lim.min, m.spec.speed ?? lim.cruise));
    if (!timed) { if (on) go(usual); return; }

    const need = resolveTime(m.path[j]!.time, this.hHour[m.side] ?? null)!, left = need - this.ctx.time;
    const c: Course = { from: u.pos, speed: u.speed, points: m.path.slice(m.next, j + 1), stops: j === m.path.length - 1 && m.loopFrom === null, ...(m.path[j + 1] && !m.path[j]!.refuel ? { beyond: m.path[j + 1]! } : {}) };
    const waiting = m.holding || fresh, floor = Math.max(lim.min, Math.min(lim.floor, m.spec.speed ?? Infinity));
    const s = speedFor(p, c, left, { min: waiting ? floor : lim.min, max: lim.max });
    m.doubt = s.late > ON_TIME[u.domain] ? m.doubt + 1 : 0;
    if (m.doubt >= 3 && !m.missed.includes(j)) {
      m.missed.push(j);
      this.ctx.emit('timeMissed', u, `${m.name}: ${u.name} cannot be at ${pointName(m.path[j], j)} by ${this.ctx.say(need)}, ${lateness(Math.round(s.late))} at best.`);
    }
    if (!on) return;
    if (s.wait > (m.holding ? 5 : waiting ? (air ? 60 : 10) : 120)) {
      if (m.holding) return;
      m.holding = true;
      this.ctx.order(m, u.id, { type: 'stop' });
      if (air) this.ctx.order(m, u.id, { type: 'speed', speed: loiterSpeed(u, plan.performance(u), u.orderedAltitude) });
      return;
    }
    if (left > (air ? 12 : 60) || fresh || m.holding) go(s.speed);
  }

  /** Climbs at once, comes down only when it must. */
  private height(m: Mission, u: Unit): void {
    const at: PathPoint = m.path[m.next]!, goal = at.altitude ?? m.height;
    if (Math.abs(goal - u.orderedAltitude) < 1) return;
    const perf = this.ctx.plan(m.side).performance(u);
    if (goal > u.altitude || (!m.holding && distance(u.pos, at) - turnRadius(pack([u], () => perf), u.speed) * 0.6 <= descentDistance(perf, u.altitude - goal, u.speed))) this.ctx.order(m, u.id, { type: 'altitude', altitude: goal });
  }

  /** Follows a moving target on the side's own plot. */
  private retarget(m: Mission, lead: { unit: Unit; member: Member }): void {
    const i = m.path.findIndex((x) => x.role === 'target'), c = this.ctx.plan(m.side).contacts().find((x) => x.id === m.spec.target!.trackId);
    if (i < m.next || !c) return;
    const at = aimPoint(c, distance(lead.unit.pos, m.path[i]!) / Math.max(5 * KNOT, lead.unit.speed));
    if (!at || distance(at, m.path[i]!) < 300) return;
    Object.assign(m.path[i]!, at);
    if (lead.member.state === 'on' && !m.holding) this.ctx.order(m, lead.unit.id, { type: 'route', points: m.path.map((x) => ({ lat: x.lat, lon: x.lon })), from: m.next });
  }

  private checkConditions(m: Mission): void {
    const { returnFuel, returnDamage } = m.spec, before = this.leader(m)?.unit.id;
    if (m.path[m.next]?.role === 'home') return; // already going
    for (const { unit, member } of this.present(m)) {
      if (member.state !== 'on') continue;
      if (unit.nav.kind === 'refuel' && this.tankerAhead(unit) !== null) continue; // about to be filled up
      const left = unit.fuel / this.ctx.plan(m.side).performance(unit).get('fuelCapacity');
      const why = returnFuel !== undefined && left <= returnFuel ? `fuel is down to ${Math.round(left * 100)}%`
        : returnDamage !== undefined && unit.damage > 0 && unit.damage >= returnDamage ? `damage has reached ${Math.round(unit.damage * 100)}%` : null;
      if (!why) continue;
      member.state = 'returning';
      this.ctx.order(m, unit.id, { type: 'route', points: wayHome(m.home!, unit.domain === 'air' ? [] : m.passed) });
      this.ctx.order(m, unit.id, { type: 'speed', speed: this.ctx.plan(m.side).performance(unit).get('cruiseSpeed') });
      if (unit.domain === 'air') this.ctx.order(m, unit.id, { type: 'altitude', altitude: m.height });
      this.ctx.emit('missionReturn', unit, `${m.name}: ${unit.name} is turning back, ${why}.`);
    }
    if (this.leader(m)?.unit.id !== before) this.newLead(m);
  }

  private checkHome(m: Mission, u: Unit, member: Member): void {
    if (u.nav.kind === 'route' || u.nav.kind === 'land') return;
    member.state = 'out';
    if (distance(u.pos, m.home!) < ORBIT) this.idle(u, [u], `back at the return point`);
  }

  /** The task is done: go back if that was asked for, otherwise stop and say so. */
  private wrapUp(m: Mission, lead: Unit): void {
    const here = this.present(m).filter((x) => x.member.state === 'on' || x.member.state === 'steered');
    if (m.spec.thenReturn && m.path[m.next]?.role !== 'home' && m.home) {
      m.path = wayHome(m.home, lead.domain === 'air' ? [] : m.passed);
      m.loopFrom = null; m.next = 0; m.missed = [];
      this.ctx.emit('missionComplete', lead, `${m.name} is done; ${names(here.map((x) => x.unit))} going back.`);
      for (const x of here) x.member.state = 'on';
      this.formUp(m);
      this.drive(m, true);
      return;
    }
    for (const x of here) { x.member.state = 'out'; if (x.unit !== lead || x.unit.nav.kind !== 'none') this.ctx.order(m, x.unit.id, { type: 'stop' }); }
    if (!this.present(m).length) { m.status = 'complete'; m.endedAt = this.ctx.time; }
    this.ctx.emit('missionComplete', lead, `${m.name} is complete.`);
    this.idle(lead, here.map((x) => x.unit), `${m.name} is over`);
  }

  private idle(lead: Unit, units: Unit[], why: string): void {
    const landing = units.filter((u) => u.homeId && this.ctx.order(undefined, u.id, { type: 'land' }).ok);
    if (landing.length) this.ctx.emit('goingHome', landing[0]!, `${names(landing)} going back to land: ${why}.`);
    units = units.filter((u) => !landing.includes(u));
    if (!units.length) return;
    lead = units.includes(lead) ? lead : units[0]!;
    this.ctx.emit('unitIdle', lead, `${names(units)} idle: ${why}. Waiting for orders.`);
  }

  /** Takes a unit off whatever it was on, because it has been given something else. */
  private leave(unitId: string): void {
    const at = this.of(unitId);
    if (!at) return;
    const m = at.mission, before = this.leader(m)?.unit.id;
    at.member.state = 'out';
    if (!this.present(m).length) { m.status = 'cancelled'; m.endedAt = this.ctx.time; } else if (m.status === 'running' && this.leader(m)?.unit.id !== before) this.newLead(m);
  }

  private tidyGroups(): void {
    for (let i = this.groups.length - 1; i >= 0; i--) if (this.groups[i]!.unitIds.length < 2) this.groups.splice(i, 1);
  }
}

const usesH = (m: Mission): boolean => !!m.spec.task || JSON.stringify([m.spec, m.path]).includes('"h":');
const names = (units: Unit[]): string => `${units[0]!.name}${units.length > 1 ? ` and ${units.length - 1} more are` : ' is'}`;
/** "3 min late", "20 s early". */
export function lateness(seconds: number): string {
  const s = Math.abs(seconds);
  return `${s < 100 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`} ${seconds < 0 ? 'early' : 'late'}`;
}
