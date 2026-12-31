import { describe, expect, it } from 'vitest';
import { type LatLon, destination, distance } from '../src/sim/geo';
import { FOOT, KNOT, NM } from '../src/sim/measure';
import type { MissionSpec, Waypoint } from '../src/sim/missions/types';
import { Rng } from '../src/sim/rng';
import type { World } from '../src/sim/world';
import { DDG, FA18, HERE, duel, record } from './helpers';

const plan = (w: World, spec: MissionSpec) => w.planMission('US', spec);
const go = (w: World, spec: MissionSpec) => { const r = w.issue({ side: 'US', plan: { type: 'mission', spec } }); if (!r.ok) throw new Error(r.reason); return w.missions.all.at(-1)!; };
const middle = (x: number[]) => x.slice().sort((a, b) => a - b)[Math.floor(x.length / 2)]!;
const worst = (x: number[]) => Math.max(...x.map(Math.abs));

/** A wandering route with a time on some points, asking for speeds between `slow` and `fast` knots. */
function randomRoute(r: Rng, air: boolean, slow: number, fast: number): Waypoint[] {
  const route: Waypoint[] = []; let at: LatLon = HERE, course = r.next() * 360, t = 0;
  const n = 3 + Math.floor(r.next() * 3);
  for (let i = 0; i < n; i++) {
    const leg = (air ? 30 + r.next() * 90 : 8 + r.next() * 25) * NM, v = (slow + r.next() * (fast - slow)) * KNOT;
    course += (r.next() - 0.5) * 200; at = destination(at, course, leg); t += leg / v;
    route.push({ ...at, ...(r.next() < 0.6 || i === n - 1 ? { time: { clock: Math.round(t + (air ? 30 : 180)) } } : {}), ...(air && r.next() < 0.5 ? { altitude: (5 + r.next() * 25) * 1000 * FOOT } : {}) });
  }
  return route;
}

/** Flies a set of random timed routes and compares every arrival with the time asked for and the plan's word. */
function trial(type: string, slow: number, fast: number, runs: number, size = 1) {
  const air = type === FA18.id, tol = air ? 15 : 60, out = { errors: [] as number[], flagged: 0, missed: 0, both: 0, falseAlarm: 0, silent: 0, warned: 0, n: 0, fuel: [] as number[], clock: [] as number[] };
  for (let seed = 1; seed <= runs; seed++) {
    const w = duel(Array.from({ length: size }, (_, i) => ({ type, side: 'US', lat: HERE.lat - i * 0.02, speedKn: air ? 420 : 15, ...(air ? { altitudeFt: 25000 } : {}) })), { seed });
    const spec: MissionSpec = { kind: 'transit', unitIds: w.units.map((u) => u.id), route: randomRoute(new Rng(seed * 77), air, slow, fast) }, p = plan(w, spec), m = go(w, spec);
    // The unit's own word for when it arrived is checked: how much further from the point it was then than at its nearest, in seconds of travel.
    const near = spec.route.map(() => ({ d: Infinity, v: 1 })), log: LatLon[] = [];
    while (m.status === 'running' && w.time < 40 * 3600) { w.step(); log[w.time] = { ...w.units[0]!.pos }; spec.route.forEach((q, i) => { if (Math.abs(i - m.next) > 1) return; const d = distance(w.units[0]!.pos, q); if (d < near[i]!.d) near[i] = { d, v: w.units[0]!.speed }; }); }
    for (const a of m.arrivals) {
      const n = near[a.index]!, then = log[Math.round(a.actual)];
      if (then) out.clock.push((distance(then, spec.route[a.index]!) - n.d) / Math.max(1, n.v));
      const late = a.actual - a.required, flag = p.problems.some((x) => x.level === 'bad' && x.text.startsWith('Cannot be at') && x.text.includes(' by ') && x.leg === a.index);
      const miss = late > tol; out.n++;
      if (flag) out.flagged++;
      if (miss) { out.missed++; if (flag) out.both++; else { out.silent++; } if (m.missed.includes(a.index)) out.warned++; } else { if (flag) out.falseAlarm++; out.errors.push(late); }
    }
    if (m.status === 'complete') out.fuel.push(Math.min(...w.units.map((u) => u.fuel / w.performance(u).get('fuelCapacity'))) - p.legs.at(-1)!.fuel);
  }
  return out;
}

describe('timed routes', () => {
  it.each([['destroyer', DDG.id, 8, 26, 60, 1], ['F/A-18E', FA18.id, 330, 500, 60, 1], ['pair of F/A-18E', FA18.id, 330, 480, 30, 2], ['two destroyers', DDG.id, 8, 24, 30, 2]] as const)('meets possible times: %s', (name, type, slow, fast, runs, size) => {
    const t = trial(type, slow, fast, runs, size);
    console.log(`  ${name}, ${runs} random routes, ${t.n} timed points: error middle ${middle(t.errors.map(Math.abs)).toFixed(1)} s, worst ${worst(t.errors).toFixed(0)} s; ${t.missed} missed, ${t.flagged} flagged; plan's fuel wrong by ${(100 * worst(t.fuel)).toFixed(1)}% of a tank at worst; at the reported arrival the unit was within ${worst(t.clock).toFixed(0)} s of its true nearest point`);
    expect(worst(t.clock)).toBeLessThan(30);
    expect(t.missed).toBeLessThanOrEqual(t.flagged);
    expect(t.silent).toBe(0);
    expect(worst(t.errors)).toBeLessThanOrEqual(type === FA18.id ? 15 : 60);
    expect(worst(t.fuel)).toBeLessThan(0.05);
  });

  it.each([['destroyer', DDG.id, 20, 45], ['F/A-18E', FA18.id, 400, 1700]] as const)('flags impossible times before the start: %s', (name, type, slow, fast) => {
    const t = trial(type, slow, fast, 60);
    console.log(`  ${name}, 60 routes asking for up to ${fast} kn, ${t.n} timed points: ${t.missed} missed by the unit, ${t.both} of them flagged beforehand, ${t.falseAlarm} flagged but met; ${t.warned} raised an alert on the way`);
    expect(t.missed).toBeGreaterThan(20);
    expect(t.both / t.missed).toBeGreaterThan(0.9);
    expect(t.falseAlarm / t.n).toBeLessThan(0.05);
    expect(t.warned / t.missed).toBeGreaterThan(0.95);
  });

  it('brings ships and aircraft from different places to one H-hour, and follows it when it moves', () => {
    const errors: number[] = [], aim = destination(HERE, 45, 30 * NM);
    for (let seed = 1; seed <= 20; seed++) {
      const w = duel([
        { type: DDG.id, side: 'US' },
        { type: FA18.id, side: 'US', lat: 18.5, speedKn: 420, altitudeFt: 25000 },
        { type: FA18.id, side: 'US', lat: 20, lon: 133, speedKn: 420, altitudeFt: 25000 }], { seed });
      w.issue({ side: 'US', plan: { type: 'hHour', at: 5400 } });
      const offsets = [0, -300, 120], ms = w.units.map((u, i) => go(w, { kind: 'transit', unitIds: [u.id], start: i ? { h: -40 * 60 } : { clock: 0 }, route: [{ ...destination(aim, 120 * i, 5 * NM), time: { h: offsets[i]! } }] }));
      w.run(1800);
      w.issue({ side: 'US', plan: { type: 'hHour', at: 6600 } });
      while (ms.some((m) => m.status !== 'complete') && w.time < 6 * 3600) w.step();
      ms.forEach((m, i) => errors.push(m.arrivals[0]!.actual - (6600 + offsets[i]!)));
    }
    console.log(`  a destroyer and two aircraft at H, H-5 min and H+2 min, H-hour moved back 20 min half an hour in, 20 seeds: worst error ${worst(errors).toFixed(0)} s`);
    expect(errors).toHaveLength(60); expect(worst(errors)).toBeLessThanOrEqual(60);
  });

  it('waits when a time is too far off, and flags a height it cannot reach and fuel it does not have', () => {
    const w = duel([{ type: DDG.id, side: 'US' }, { type: FA18.id, side: 'US', speedKn: 420, altitudeFt: 1000 }], { likely: true }), far = (d: number) => destination(HERE, 90, d * NM);
    const say = (s: MissionSpec) => plan(w, s).problems.filter((p) => p.level !== 'info').map((p) => p.text);
    const climb = say({ kind: 'transit', unitIds: ['u1'], route: [{ ...destination(w.units[1]!.pos, 90, 6 * NM), altitude: 35000 * FOOT }] });
    const fuel = say({ kind: 'transit', unitIds: ['u1'], route: [far(2500)] }), none = say({ kind: 'transit', unitIds: ['u1'], route: [far(100)] });
    console.log(`  ${climb[0]}\n  ${fuel[0]}`);
    expect(climb[0]).toContain('Cannot be at 35000 ft'); expect(fuel[0]).toContain('runs out of fuel'); expect(none).toEqual([]);
    const early = go(w, { kind: 'transit', unitIds: ['u0'], route: [{ ...far(10), time: { clock: 6 * 3600 } }] });
    w.run(1800); expect(early.holding).toBe(true); expect(w.units[0]!.speed).toBeLessThan(0.1);
    while (early.status === 'running') w.step();
    record('destroyer, 10 nm in 6 h: waits, then arrives off by', early.arrivals[0]!.actual - 6 * 3600, undefined, 's');
    expect(Math.abs(early.arrivals[0]!.actual - 6 * 3600)).toBeLessThan(60);
    expect(distance(w.units[0]!.pos, far(10))).toBeLessThan(200);
  });
});
