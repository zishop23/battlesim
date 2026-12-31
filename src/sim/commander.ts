import { Theatre, type View } from './theatre';
import { destination, distance, type LatLon } from './geo';
import type { Order } from './orders';
import type { Unit } from './unit';
import type { Contact } from './picture';

// Fictional scenario settings, in seconds and metres. No extra sensor access at higher aggression.
export const firstWatch = {
  side: 'PRC',
  era: 'First Watch, modern',
  interval: 20,
  radius: 250000,
  search: 180,
  reserve: 1,
  confidence: 0.65,
  groups: [
    { role: 'air', ids: ['j16-1'] },
    { role: 'fleet', ids: ['ddg-119', 'ffg-530'] },
    { role: 'undersea', ids: ['ssn-409', 'ss-330'] },
    { role: 'watch', ids: ['kj500-1'] },
  ],
  base: 'longtian',
  loads: { 'j16-1': 'air' } as Record<string, string>,
};
export type Doctrine = typeof firstWatch;
export interface Picture extends View {
  eligible: (u: Unit, id: string, c: Contact) => boolean;
}
type Task = { id: number; pos: LatLon; seen: number; searching: boolean };
export class Commander {
  theatre = new Theatre();
  next = 0;
  patrol: Record<string, Order> = {};
  tasks: Record<string, Task> = {};
  cooldown: Record<number, number> = {};
  pending: Record<string, boolean> = {};
  shots = 0;
  constructor(readonly doctrine: Doctrine) {}
  step(p: Picture) {
    if (p.time < this.next) return;
    const d = this.doctrine;
    for (const u of p.own)
      if (!this.patrol[u.id] && u.nav.kind === 'route')
        this.patrol[u.id] = {
          type: 'route',
          points: u.nav.points.map((x) => ({ ...x })),
          loopFrom: u.nav.loopFrom,
        };
    this.theatre.step(p);
    const assigned = new Set(p.missions().flatMap((m) => m.spec.unitIds));
    this.next = p.time + d.interval;
    for (const id of Object.keys(this.cooldown)) if (this.cooldown[+id]! <= p.time) delete this.cooldown[+id];
    // Theatre priorities are derived exclusively from delivered plots.
    const plots = p.contacts.filter(
      (c) =>
        c.estimate &&
        !c.lost &&
        !c.estimate.stale &&
        c.age <= 60 &&
        c.affiliation !== 'neutral' &&
        c.domain !== 'land' &&
        c.category !== 'merchant ship' &&
        !(c.category === 'decoy' && (c.confidence ?? 1) >= d.confidence),
    );
    const priority = (c: Contact) =>
      Math.min(...p.own.filter((u) => u.status === 'active').map((u) => distance(u.pos, c.estimate!.pos))) +
      (c.affiliation === 'hostile' ? 0 : d.radius / 2) +
      (c.category === 'decoy' ? d.radius : 0);
    plots.sort((a, b) => priority(a) - priority(b) || a.id - b.id);
    for (const g of d.groups) {
      const available: Unit[] = [];
      for (const u of p.own.filter((u) => g.ids.includes(u.id))) {
        if (assigned.has(u.id)) continue;
        if (u.domain === 'surface' && u.status === 'active' && u.nav.kind === 'none' && this.patrol[u.id]) {
          this.resume(p, u);
          p.issue(u, { type: 'speed', speed: 7 });
        }
        if (u.status === 'landed' && u.aboard?.state === 'ready' && !u.damage) {
          if (p.issue(u, { type: 'launch' })) this.pending[u.id] = true;
          continue;
        }
        if (u.status !== 'active' || u.nav.kind === 'land' || u.nav.kind === 'refuel') continue;
        if (this.pending[u.id]) {
          delete this.pending[u.id];
          this.resume(p, u);
        }
        if (u.domain === 'air' && (p.low(u) || u.damage > 0)) {
          if (u.homeId) p.issue(u, { type: 'land' });
          continue;
        }
        if (g.role !== 'watch' && u.damage < 0.5) available.push(u);
      }
      // Allocate one responder per plot per group. Leave missile defence to local self-defence.
      for (const c of plots) {
        if (
          c.domain === 'surface' ||
          c.category === 'missile' ||
          (g.role === 'air' && c.domain !== 'air') ||
          (g.role === 'undersea' && c.domain === 'air')
        )
          continue;
        const range = (u: Unit) => distance(u.pos, c.estimate!.pos);
        available.sort((a, b) => range(a) - range(b));
        const u = available[0];
        if (!u || range(u) > d.radius) continue;
        if (this.engage(p, u, c) || g.role === 'air') {
          available.shift();
          if (g.role === 'air') this.follow(p, u, c);
        }
      }
      for (const u of available) {
        const task = this.tasks[u.id];
        if (!task) continue;
        const report = p.contacts.find((c) => c.id === task.id);
        if (
          p.time - task.seen >= d.search ||
          (report && !report.lost && !plots.includes(report) && !report.estimate?.stale && report.age <= 60)
        )
          this.resume(p, u);
        else if (!task.searching)
          task.searching = p.issue(u, {
            type: 'route',
            points: [0, 120, 240].map((a) => destination(task.pos, a, 6000)),
            loopFrom: 0,
          });
      }
    }
  }
  private engage(p: Picture, u: Unit, c: Contact) {
    if (c.affiliation !== 'hostile' || this.cooldown[c.id]) return false;
    for (const bay of u.arms?.bays ?? [])
      for (const [weapon, n] of Object.entries(bay.load)) {
        if (n <= this.doctrine.reserve || !p.eligible(u, weapon, c)) continue;
        if (p.issue(u, { type: 'fire', track: c.id, weapon, count: 1 })) {
          this.shots++;
          this.cooldown[c.id] = p.time + 90;
          return true;
        }
      }
    return false;
  }
  private follow(p: Picture, u: Unit, c: Contact) {
    const pos = c.estimate!.pos,
      old = this.tasks[u.id];
    if (old && old.id === c.id && !old.searching && distance(old.pos, pos) < 2000) {
      old.seen = p.time - c.age;
      return;
    }
    if (p.issue(u, { type: 'route', points: [{ ...pos }] }))
      this.tasks[u.id] = { id: c.id, pos: { ...pos }, seen: p.time - c.age, searching: false };
  }
  private resume(p: Picture, u: Unit) {
    delete this.tasks[u.id];
    p.issue(u, this.patrol[u.id] ?? { type: 'stop' });
  }
}
