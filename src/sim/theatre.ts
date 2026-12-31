import type { Contact } from './picture';
import type { Unit } from './unit';
import type { Mission } from './missions/types';
import type { PlanCommand, Order } from './orders';
import { destination, distance, bearing } from './geo';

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
  grouped = false;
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
    const radar = v.own.find(
      (u) => u.typeId === 'kj-500' && u.status === 'active' && !u.damage && !v.low(u) && u.nav.kind !== 'land',
    );
    if (!radar) return;
    const active = v.missions().find((m) => m.spec.unitIds.includes(radar.id));
    if (active && (active.name !== 'Outer watch' || this.scout === target?.id || !target)) return;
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
    )
      this.scout = target?.id;
  }
}
