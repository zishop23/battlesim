import { speed, weapons, reach } from './combat';
import type { MissionSpec } from './missions/types';
import { layout } from './strikes';

import type { Contact } from './picture';
import type { Unit } from './unit';
import type { Mission } from './missions/types';
import type { PlanCommand, Order } from './orders';
import { destination, distance, bearing, wrap180 } from './geo';

// First Watch tuning and provenance: docs/FIRST_WATCH.md. No access to World.
export interface View {
  time: number;
  own: Unit[];
  contacts: Contact[];
  missions: () => Mission[];
  plan: (order: PlanCommand['plan']) => boolean;
  issue: (u: Unit, o: Order) => boolean;
  low: (u: Unit) => boolean;
}
export const firm = (c: Contact) =>
  c.affiliation === 'hostile' &&
  !!c.estimate &&
  !c.lost &&
  !c.estimate.stale &&
  c.age <= 45 &&
  c.estimate.a <= 5000;
export class Theatre {
  objective = 'patrol';
  next = 0;
  scout?: number;
  searching = false;
  grouped = false;
  operations = new Operations();
  step(v: View) {
    if (v.time < this.next) return;
    this.next = v.time + 20;
    const fleet = v.own.filter((u) => u.domain === 'surface' && u.status === 'active');
    if (!this.grouped && fleet.length > 1)
      this.grouped = v.plan({ type: 'group', name: 'Outer patrol', unitIds: fleet.map((u) => u.id) });
    const contacts = v.contacts.filter(
      (c) =>
        c.domain === 'surface' &&
        c.affiliation !== 'neutral' &&
        c.category !== 'merchant ship' &&
        c.estimate &&
        c.age < 600,
    );
    const rank = (c: Contact) =>
      (c.typeId?.startsWith('cvn-') ? 8 : 0) +
      (c.affiliation === 'hostile' ? 4 : 0) +
      (firm(c) ? 2 : 0) +
      (c.category === 'warship' ? 1 : 0);
    contacts.sort((a, b) => rank(b) - rank(a) || a.id - b.id);
    const target = contacts[0];
    this.objective = target ? (firm(target) ? 'concentrate' : 'search') : 'patrol';
    if (target && firm(target)) this.operations.plan(v, target, fleet);
    else
      for (const m of v
        .missions()
        .filter((m) => m.name === 'Fleet concentration' || m.name === 'Separate approach'))
        v.plan({ type: 'cancel', missionId: m.id });
    const radar = v.own.find(
      (u) => u.typeId === 'kj-500' && u.status === 'active' && !u.damage && !v.low(u) && u.nav.kind !== 'land',
    );
    if (!radar) return;
    const active = v.missions().find((m) => m.spec.unitIds.includes(radar.id));
    const searching = !!target && !firm(target);
    if (
      active &&
      (active.name !== 'Outer watch' || (this.scout === target?.id && this.searching === searching) || !target)
    )
      return;
    const anchor = fleet[0]?.pos ?? radar.pos;
    const fix = target?.estimate?.pos;
    const centre = fix
      ? destination(anchor, bearing(anchor, fix), Math.min(120000, distance(anchor, fix)))
      : anchor;
    const area = [45, 135, 225, 315].map((a) => destination(centre, a, 35000));
    if (
      v.plan({
        type: 'mission',
        spec: {
          name: 'Outer watch',
          unitIds: [radar.id],
          kind: target && !firm(target) ? 'search' : 'patrol',
          area,
          laneSpacing: 20000,
          route: [],
          emissions: 'radars',
          finish: { clock: v.time + 2400 },
          thenReturn: true,
          returnFuel: 0.32,
        },
      })
    ) {
      this.scout = target?.id;
      this.searching = searching;
    }
  }
}

function stores(u: Unit, id: string) {
  return (
    u.arms?.bays.reduce((n, b) => n + (u.arms!.disabled.includes('mount:' + b.id) ? 0 : (b.load[id] ?? 0)), 0) ?? 0
  );
}
export class Operations {
  packageId?: number;
  track?: number;
  retry = 0;
  cancelled = 0;
  committed = 0;
  // Revalidate on each simulation tick, including between paired releases.
  guard(v: View) {
    if (this.track === undefined) return;
    const active = v.missions().filter((m) => m.packageId === this.packageId);
    if (!active.length) {
      this.track = undefined;
      return;
    }
    if (!active.some((m) => m.spec.task?.role === 'striker')) return;
    if (
      v.contacts.some(
        (c) => c.id === this.track && c.domain === 'surface' && c.category !== 'merchant ship' && firm(c),
      )
    )
      return;
    for (const m of active) {
      v.plan({ type: 'cancel', missionId: m.id });
      const u = v.own.find((x) => x.id === m.spec.unitIds[0]);
      if (u?.domain === 'air' && u.status === 'active') v.issue(u, { type: 'land' });
    }
    this.track = undefined;
    this.cancelled++;
    this.retry = v.time + 120;
  }
  plan(v: View, target: Contact, fleet: Unit[]) {
    if (this.track !== undefined || v.time < this.retry || !firm(target)) return;
    this.retry = v.time + 120;
    const fix = target.estimate!.pos;
    const busy = new Set(v.missions().flatMap((m) => m.spec.unitIds));
    const guards = v.contacts.filter(
      (c) => c.id !== target.id && c.category === 'warship' && firm(c) && distance(fix, c.estimate!.pos) < 50000,
    ).length;
    const losses = v.own.filter((u) => u.status === 'lost').length;
    const demand = (target.typeId?.startsWith('cvn-') ? 8 : 4) + 4 * guards;
    const approach = 'Fleet concentration';
    const axes = 'Separate approach';
    const axis = (u: Unit) => bearing(fix, u.pos);
    const separation = (a: Unit, b: Unit) => Math.abs(wrap180(axis(a) - axis(b)));
    const moving = v.missions().find((m) => m.name === axes);
    if (moving) {
      const ship = fleet.find((u) => moving.spec.unitIds.includes(u.id));
      if (ship && fleet.some((u) => u !== ship && separation(ship, u) < 30)) return;
      if (v.plan({ type: 'cancel', missionId: moving.id }) && ship) busy.delete(ship.id);
    }
    for (const mission of v.missions().filter((m) => m.name === approach)) {
      const ship = fleet.find((u) => u.id === mission.spec.unitIds[0]);
      if (ship && distance(ship.pos, fix) < 160000 && v.plan({ type: 'cancel', missionId: mission.id }))
        busy.delete(ship.id);
    }
    const candidates = fleet
      .flatMap((u) => {
        if (busy.has(u.id) || u.damage || u.standing.weapons === 'hold') return [];
        const weapon = ['yj-18', 'yj-83'].find(
          (id) => stores(u, id) >= 4 && distance(u.pos, fix) < reach(weapons.get(id)!, u) * 0.94,
        );
        if (!weapon) return [];
        const flight = Math.round(distance(u.pos, fix) / speed(weapons.get(weapon)!));
        const capacity = 2 * Math.floor((stores(u, weapon) - 2 - losses) / 2);
        return [{ u, weapon, flight, capacity }];
      })
      .filter((x) => x.capacity >= 2);
    if (
      !candidates.length ||
      candidates.reduce((s, x) => s + x.capacity, 0) < demand ||
      (demand >= 8 && candidates.length < 2)
    ) {
      for (const u of fleet) {
        const range = distance(u.pos, fix);
        if (
          busy.has(u.id) ||
          u.damage ||
          range <= 160000 ||
          range > 450000 ||
          u.standing.weapons === 'hold' ||
          !['yj-18', 'yj-83'].some((id) => stores(u, id) >= 4 + losses)
        )
          continue;
        v.plan({
          type: 'mission',
          spec: {
            name: approach,
            kind: 'transit',
            unitIds: [u.id],
            route: [destination(u.pos, bearing(u.pos, fix), range - 150000)],
            speed: 10,
          },
        });
      }
      return;
    }
    // Two hulls on the same radial do not make a multi-direction package.
    if (demand >= 8 && candidates.length === 2) {
      const a = candidates[0]!.u,
        b = candidates[1]!.u;
      if (separation(a, b) < 30) {
        const delta = wrap180(axis(b) - axis(a)) < 0 ? -45 : 45;
        for (const offset of [delta, -delta]) {
          const station = destination(fix, axis(a) + offset, Math.min(150000, distance(b.pos, fix)));
          if (
            v.plan({
              type: 'mission',
              spec: { name: axes, kind: 'transit', unitIds: [b.id], route: [station], speed: 10 },
            })
          )
            break;
        }
        return;
      }
    }
    const hour = v.time + 180 + Math.max(...candidates.map((x) => x.flight));
    const specs: MissionSpec[] = [];
    let left = demand;
    for (const [i, { u, weapon, flight, capacity }] of candidates.entries()) {
      const later = candidates.slice(i + 1);
      const count = Math.min(
        capacity,
        Math.max(left - later.reduce((s, x) => s + x.capacity, 0), 2 * Math.ceil(left / (2 * (1 + later.length)))),
      );
      if (count <= 0) continue;
      left -= count;
      const end = hour - v.time - flight + 180;
      const rate = Math.max(4, u.speed);
      const route = Array.from({ length: count / 2 }, (_, k) => ({
        ...destination(u.pos, u.course, (rate * end * (k + 1)) / (count / 2)),
        release: { weapon, count: 2, track: target.id, at: { h: -flight + 10 * k } },
      }));
      specs.push({
        kind: 'transit',
        name: 'Fleet strike',
        unitIds: [u.id],
        task: { role: 'striker' },
        route,
        speed: rate,
        thenReturn: true,
      });
    }
    if (left || !specs.length) return;
    for (const s of specs) v.issue(v.own.find((x) => x.id === s.unitIds[0])!, { type: 'doctrine', pair: true });
    const support = this.support(v, target, hour, busy);
    const send = (rows: MissionSpec[]) => v.plan({ type: 'package', specs: rows, hour });
    if (send([...specs, ...support]) || (support.length && send(specs))) {
      this.packageId = v.missions().find((m) => m.name === 'Fleet strike')?.packageId;
      this.track = target.id;
      this.committed += demand;
      this.retry = hour + 600;
    }
  }
  private support(v: View, c: Contact, hour: number, busy: Set<string>): MissionSpec[] {
    const jets = v.own.filter(
      (u) =>
        ['j16-2', 'j16-3'].includes(u.id) &&
        u.typeId === 'j-16' &&
        u.status === 'landed' &&
        u.aboard?.state === 'ready' &&
        !u.damage &&
        !busy.has(u.id),
    );
    const [lead, wing] = jets;
    if (
      !lead ||
      !wing ||
      !v.issue(lead, { type: 'load', kit: 'echo-j' }) ||
      !v.issue(wing, { type: 'load', kit: 'air' })
    )
      return [];
    const heading = bearing(lead.pos, c.estimate!.pos);
    const point = destination(lead.pos, heading, (hour - v.time + 120) * 200);
    const decoy = layout(lead, 'decoy carrier', [{ ...point, time: { h: 120 } }]);
    decoy.route[0]!.release = {
      weapon: 'echo-j',
      profile: 'fighter',
      count: 1,
      at: { h: -180 },
      jam: { from: -180, until: 60, heading, width: 90, track: c.id },
    };
    const escort = layout(wing, 'escort', [point]);
    escort.kind = 'escort';
    escort.route = [];
    escort.escortId = lead.id;
    escort.escort = { mode: 'close', distance: 3000, angle: 150 };
    escort.finish = { h: 180 };
    return [decoy, escort];
  }
}
