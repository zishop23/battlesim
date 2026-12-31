import { describe, expect, it } from 'vitest';
import { destination, distance } from '../src/sim/geo';
import { FOOT, KNOT, NM, POUND } from '../src/sim/measure';
import type { MissionSpec } from '../src/sim/missions/types';
import type { Order } from '../src/sim/orders';
import { World as Sim, type World } from '../src/sim/world';
import { HERE, SHEETS, duel, realMap, scenario, sheet } from './helpers';

const TANKER = { id: 't', type: 'kc-46a', side: 'US', speedKn: 420, altitudeFt: 25000 }, east = (d: number) => destination(HERE, 90, d * NM);
const tell = (w: World, unitId: string, order: Order) => w.issue({ side: 'US', unitId, order });
const go = (w: World, spec: MissionSpec) => { const r = w.issue({ side: 'US', plan: { type: 'mission', spec } }); if (!r.ok) throw new Error(r.reason); return w.missions.all.at(-1)!; };
const share = (w: World, id: string) => w.unit(id)!.fuel / w.performance(w.unit(id)!).get('fuelCapacity');
const until = (w: World, done: () => boolean, most: number) => { let t = 0; while (!done() && t < most) { w.step(); t++; } return t; };
const bad = (w: World, spec: MissionSpec) => w.planMission('US', spec).problems.filter((p) => p.level !== 'info').map((p) => p.text);
const range = (x: number[], digits = 0) => `${Math.min(...x).toFixed(digits)}-${Math.max(...x).toFixed(digits)}`;

describe('aerial refuelling', () => {
  it('passes fuel at the rate of the data sheets, out of the tanker’s own tanks', () => {
    for (const [type, method] of [['f-35a', 'boom'], ['b-2', 'boom'], ['b-52h', 'boom'], ['fa-18e', 'drogue'], ['f-35c', 'drogue'], ['h-6n', 'drogue']] as const) {
      const from = type === 'b-52h' ? 0.6 : 0.3, w = duel([TANKER, { id: 'a', type, side: 'US', ...destination(HERE, 200, 20 * NM), speedKn: 440, altitudeFt: 28000, fuelFraction: from }], { likely: true }), t = w.unit('t')!, a = w.unit('a')!;
      expect(tell(w, 'a', { type: 'refuel', tankerId: 't' }).ok).toBe(true);
      const nav = () => (a.nav.kind === 'refuel' ? a.nav : null), before = t.fuel;
      let burnt = 0, flowing = 0, gap = 0, taken = 0;
      const total = until(w, () => { burnt += t.fuelFlow; const n = nav(); if (n && n.taken > taken) { flowing++; gap = Math.max(gap, distance(a.pos, t.pos)); taken = n.taken; } return !n; }, 7200);
      const given = t.given!, tp = sheet('kc-46a').tanker!.figures, want = Math.min(tp[`${method}Rate`]!.value, sheet(type).receiver!.figures['rate']!.value), rate = given / POUND / ((flowing + 1) / 60);
      console.log(`  ${sheet(type).shortName} by ${method}: ${100 * from}% to full, ${(given / POUND).toFixed(0)} lb in ${(total / 60).toFixed(1)} min from 20 nm away, flowing ${rate.toFixed(0)} lb/min (data sheets ${want}); never over ${gap.toFixed(0)} m from the tanker`);
      expect(share(w, 'a')).toBeGreaterThan(0.99); expect(Math.abs(rate / want - 1)).toBeLessThan(0.03);
      expect(Math.abs(before - t.fuel - given - burnt) / before).toBeLessThan(0.001); // nothing appears or vanishes
    }
  });

  it('takes a queue in turn: one on the boom, two on the hoses, the lowest first', () => {
    for (const [type, most] of [['f-35a', 1], ['fa-18e', 2]] as const) {
      const fuel = [0.5, 0.3, 0.6, 0.4], w = duel([TANKER, ...fuel.map((f, i) => ({ id: `a${i}`, type, side: 'US', ...destination(HERE, 170 + i * 10, 15 * NM), speedKn: 440, altitudeFt: 25000, fuelFraction: f }))]);
      fuel.forEach((_, i) => tell(w, `a${i}`, { type: 'refuel', tankerId: 't' }));
      let top = 0; const on = () => w.units.filter((u) => u.nav.kind === 'refuel' && u.nav.state === 'contact').length, busy = () => w.units.some((u) => u.nav.kind === 'refuel');
      const t = until(w, () => { top = Math.max(top, on()); return !busy(); }, 7200);
      console.log(`  four ${sheet(type).shortName}s, 30-60% fuel: all full in ${(t / 60).toFixed(0)} min, at most ${top} at once`);
      expect(top).toBe(most); for (let i = 0; i < 4; i++) expect(share(w, `a${i}`)).toBeGreaterThan(0.85);
    }
  });

  it('keeps enough fuel for its own way home, and says so when it has no more to give', () => {
    const left: number[] = [];
    for (let seed = 1; seed <= 6; seed++) {
      const w = duel([{ ...TANKER, fuelFraction: 0.35, base: 'k', ...east(500) }, { id: 'a', type: 'b-52h', side: 'US', ...east(510), speedKn: 420, altitudeFt: 25000, fuelFraction: 0.2 }, { id: 'k', type: 'kadena', side: 'US' }], { seed });
      tell(w, 'a', { type: 'refuel', tankerId: 't' });
      until(w, () => w.unit('a')!.nav.kind !== 'refuel', 7200);
      expect(w.events.some((e) => e.kind === 'refuelFailed' && e.level === 'alert')).toBe(true); expect(share(w, 'a')).toBeGreaterThan(0.2); expect(share(w, 'a')).toBeLessThan(0.9);
      until(w, () => w.unit('t')!.status !== 'active', 4 * 3600);
      expect(w.unit('t')!.status).toBe('landed');
      left.push(Number(/with (\d+)%/.exec(w.events.find((e) => e.kind === 'landed' && e.unitId === 't')!.text)![1]));
    }
    console.log(`  tanker with 35% fuel, 500 nm out, asked to fill a B-52H: stops in time, lands with ${range(left)}% fuel (6 seeds)`);
    expect(Math.min(...left)).toBeGreaterThan(5);
  });

  it('extends range by what it passes', () => {
    const fly = (type: string, tanked: boolean) => {
      const s = sheet(type), kn = s.figures['cruiseSpeed']!.value, w = duel([{ ...TANKER, ...east(600) }, { id: 'a', type, side: 'US', course: 90, speedKn: kn, altitudeFt: s.figures['cruiseAltitude']!.value }], { likely: true });
      if (tanked) { go(w, { kind: 'tanker', unitIds: ['t'], route: [], station: east(600) }); go(w, { kind: 'transit', unitIds: ['a'], route: [{ ...east(600), refuel: { tankerId: 't' } }, east(9500)] }); } else tell(w, 'a', { type: 'route', points: [east(9500)] });
      until(w, () => share(w, 'a') <= 0.1, 24 * 3600);
      return distance(w.unit('a')!.pos, HERE) / NM;
    };
    for (const type of ['f-35a', 'f-35c', 'fa-18e'] as const) {
      const dry = fly(type, false), wet = fly(type, true);
      console.log(`  ${sheet(type).shortName}, one-way range with 10% left: ${dry.toFixed(0)} nm; filled up at 600 nm: ${wet.toFixed(0)} nm (+${(wet - dry).toFixed(0)})`);
      expect(wet - dry).toBeGreaterThan(450); expect(wet - dry).toBeLessThan(620);
    }
  });
});

describe('planned tanker meetings', () => {
  const setup = (seed: number, n = 2) => {
    const type = seed % 2 ? 'f-35a' : 'fa-18e', at = destination(HERE, seed * 47, (380 + 15 * (seed % 5)) * NM), far = destination(at, seed * 47 + (seed % 3) * 60, (type === 'f-35a' ? 350 : 220) * NM), ids = Array.from({ length: n }, (_, i) => `a${i}`);
    const w = duel([{ ...TANKER, base: 'k', landed: true }, ...ids.map((id) => ({ id, type, side: 'US', base: 'k', landed: true })), { id: 'k', type: 'kadena', side: 'US' }], { seed });
    const tanker: MissionSpec = { kind: 'tanker', unitIds: ['t'], route: [], station: at, onStation: { h: 0 }, finish: { h: 5400 } };
    const strike: MissionSpec = { kind: 'transit', unitIds: ids, route: [{ ...at, time: { h: 0 }, refuel: { tankerId: 't' } }, { ...far, time: { h: type === 'f-35a' ? 4200 : 3000 } }, destination(HERE, seed * 47, 150 * NM)] };
    w.issue({ side: 'US', plan: { type: 'hHour', at: 5400 } });
    return { w, at, tanker, strike, ids, type };
  };

  it('meets at the planned point and time, takes the planned fuel, and goes on', () => {
    const meet: number[] = [], kg: number[] = [], length: number[] = [], fuel: number[] = [], next: number[] = [], home: number[] = [];
    for (let seed = 1; seed <= 20; seed++) {
      const { w, tanker, strike, ids } = setup(seed), lead = (id: string) => w.unit(id)!;
      go(w, tanker);
      const plan = w.planMission('US', strike), planned = plan.meetings[0]!, m = go(w, strike), refuelled = () => w.events.find((e) => e.kind === 'refuelled' && e.text.startsWith(m.name));
      expect(plan.problems.filter((p) => p.level !== 'info'), `seed ${seed}`).toEqual([]);
      until(w, () => !!refuelled(), 3 * 3600);
      const over = refuelled()!, arrived = m.arrivals[0]!;
      meet.push(arrived.actual - arrived.required);
      kg.push(100 * (lead('t').given! / planned.kg - 1)); length.push((over.tick - planned.end) / 60);
      fuel.push(100 * (Math.min(...ids.map((id) => share(w, id))) - plan.legs[0]!.refuel!.fuel));
      until(w, () => m.arrivals.length > 1, 3 * 3600); next.push(m.arrivals[1]!.actual - m.arrivals[1]!.required);
      until(w, () => ['t', ...ids].every((id) => lead(id).status !== 'active'), 6 * 3600);
      for (const id of ['t', ...ids]) expect(lead(id).status, `seed ${seed} ${id}`).toBe('landed');
      home.push(...w.events.filter((e) => e.kind === 'landed').map((e) => Number(/with (\d+)%/.exec(e.text)![1])));
    }
    console.log(`  20 pairs and tankers from one airfield, meeting at H: ${range(meet)} s off the time; fuel passed against the plan ${range(kg, 1)}%; done ${range(length, 1)} min off the plan; fuel afterwards ${range(fuel, 1)} points off; next timed point ${range(next)} s off; everyone landed, with ${range(home)}% fuel`);
    for (const x of [...meet, ...next]) expect(Math.abs(x)).toBeLessThan(16);
    for (const x of kg) expect(Math.abs(x)).toBeLessThan(6);
    for (const x of length) expect(Math.abs(x)).toBeLessThan(3);
  });

  it('says beforehand that the same flight without the tanker runs short', () => {
    let warned = 0, back = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const { w, strike } = setup(seed), dry = { ...strike, route: strike.route.map(({ refuel: _, ...p }) => p) };
      if (bad(w, dry).some((t) => t.includes('to get home'))) warned++;
      const m = go(w, dry); until(w, () => w.time > 900 && w.units.every((u) => u.status !== 'active' || u.domain === 'land'), 8 * 3600);
      if (m.arrivals.length < 2) back++;
    }
    console.log(`  the same 12 without a tanker: ${warned} warned of beforehand, ${back} turned back before the far point`);
    expect(warned).toBe(12); expect(back).toBe(12);
  });

  it('checks the tanker itself: there, in time, near enough and with enough to give', () => {
    const { w, tanker, strike } = setup(1), says = (text: string) => expect.arrayContaining([expect.stringContaining(text)]);
    expect(bad(w, strike)).toEqual(says('has no tanker mission'));
    const off = go(w, { ...tanker, station: destination(HERE, 200, 300 * NM) }); expect(bad(w, strike)).toEqual(says('nm away')); w.issue({ side: 'US', plan: { type: 'cancel', missionId: off.id } });
    const short = go(w, { ...tanker, finish: { h: -60 }, onStation: { h: -1800 } }); expect(bad(w, strike)).toEqual(says('leaves its station')); w.issue({ side: 'US', plan: { type: 'cancel', missionId: short.id } });
    go(w, tanker); expect(bad(w, strike)).toEqual([]);
    // Two bombers want more than one tanker holds; the second is told so.
    const b = duel([{ ...TANKER, ...east(0) }, { id: 'b1', type: 'b-52h', side: 'US', ...east(-200), speedKn: 420, altitudeFt: 30000, fuelFraction: 0.65 }, { id: 'b2', type: 'b-52h', side: 'US', ...east(-250), speedKn: 420, altitudeFt: 30000, fuelFraction: 0.65 }]);
    go(b, { kind: 'tanker', unitIds: ['t'], route: [], station: HERE });
    const bomber = (id: string): MissionSpec => ({ kind: 'transit', unitIds: [id], route: [{ ...HERE, refuel: { tankerId: 't' } }, east(1000)] });
    expect(bad(b, bomber('b1'))).toEqual([]); go(b, bomber('b1')); expect(bad(b, bomber('b2'))).toEqual(says('can only give'));
    // And a tanker planned after its customers hears what they expect.
    const c = setup(3); go(c.w, c.tanker); go(c.w, c.strike); expect(bad(c.w, { ...c.tanker, onStation: { h: 1800 } })).toEqual(says('before Unit 0 is there'));
  });

  it('refuses what cannot be done, and carries on when the tanker is lost', () => {
    const w = duel([TANKER, { id: 'h', type: 'h-6k', side: 'US', ...east(5), speedKn: 400, altitudeFt: 25000 }, { id: 'a', type: 'f-35a', side: 'US', ...east(30), speedKn: 440, altitudeFt: 25000, fuelFraction: 0.5 }, { id: 'x', type: 'kc-46a', side: 'PRC', ...east(9), speedKn: 400, altitudeFt: 25000 }]);
    expect(tell(w, 'h', { type: 'refuel', tankerId: 't' }).ok).toBe(false); expect(tell(w, 'a', { type: 'refuel', tankerId: 'x' }).ok).toBe(false);
    expect(tell(w, 'a', { type: 'refuel', tankerId: 'h' }).ok).toBe(false); expect(tell(w, 't', { type: 'refuel', tankerId: 't' }).ok).toBe(false);
    go(w, { kind: 'tanker', unitIds: ['t'], route: [], station: HERE });
    const m = go(w, { kind: 'transit', unitIds: ['a'], route: [{ ...HERE, refuel: { tankerId: 't' } }, east(-200)] });
    until(w, () => w.unit('a')!.nav.kind === 'refuel', 3600); w.unit('t')!.status = 'lost'; w.run(30);
    expect(w.events.some((e) => e.kind === 'refuelFailed' && e.level === 'alert')).toBe(true); expect(w.unit('a')!.nav.kind).toBe('route');
    until(w, () => m.status === 'complete', 7200); expect(m.status).toBe('complete');
  });

  it('repeats exactly, at any pace and from the command log', () => {
    const make = () => new Sim({ seed: 9, scenario, sheets: SHEETS, terrain: realMap() }), at = { lat: 25.5, lon: 126.2 };
    const orders = (w: World) => {
      w.issue({ side: 'US', plan: { type: 'hHour', at: 2700 } });
      go(w, { kind: 'tanker', unitIds: ['pearl-21'], route: [], station: at, onStation: { h: 0 } });
      go(w, { kind: 'transit', unitIds: ['lancer-11', 'lancer-12'], route: [{ ...at, time: { h: 0 }, altitude: 25000 * FOOT, refuel: { tankerId: 'pearl-21' } }, { lat: 24, lon: 127 }], speed: 470 * KNOT });
    };
    const a = make(), b = make(), c = make();
    orders(a); orders(b); a.run(5400); for (let i = 0; i < 90; i++) b.run(60);
    for (const { tick: _, ...cmd } of a.commands) c.issue(cmd);
    c.run(5400);
    expect(a.unit('pearl-21')!.given).toBeGreaterThan(0);
    expect(b.snapshot()).toBe(a.snapshot()); expect(c.snapshot()).toBe(a.snapshot());
  });
});
