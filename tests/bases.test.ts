import { describe, expect, it } from 'vitest';
import { destination, distance } from '../src/sim/geo';
import { FOOT, NM } from '../src/sim/measure';
import type { ScenarioUnit, World } from '../src/sim/world';
import { HERE, SHEETS, duel, north, realMap, scenario } from './helpers';
import { World as Sim } from '../src/sim/world';

const FORD = { id: 'cv', type: 'cvn-78-ford', side: 'US', course: 90, speedKn: 0 }, jet = (n: number, more: Partial<ScenarioUnit> = {}) => ({ id: `j${n}`, type: 'fa-18e', side: 'US', base: 'cv', ...more });
const air = { speedKn: 480, altitudeFt: 30000 };
const until = (w: World, done: () => boolean, most: number) => { let t = 0; while (!done() && t < most) { w.step(); t++; } return t; };
const tell = (w: World, unitId: string, order: Parameters<World['issue']>[0] extends infer C ? C extends { order: infer O } ? O : never : never) => w.issue({ side: 'US', unitId, order });

describe('bases', () => {
  it('takes aircraft aboard a moving carrier, refuels them and sends them up again', () => {
    const w = duel([{ ...FORD, speedKn: 25 }, jet(1, { ...north(150 * NM), ...air, fuelFraction: 0.5 })]), u = w.unit('j1')!;
    expect(tell(w, 'j1', { type: 'land' }).ok).toBe(true);
    const down = until(w, () => u.status === 'landed', 7200), left = u.fuel / w.performance(u).get('fuelCapacity');
    const ready = until(w, () => u.aboard!.state === 'ready', 7200);
    expect(tell(w, 'j1', { type: 'launch' }).ok).toBe(true);
    const up = until(w, () => u.status === 'active', 600);
    console.log(`  F/A-18E lands on a carrier doing 25 kn from 150 nm: ${(down / 60).toFixed(0)} min, ${(100 * left).toFixed(0)}% fuel; ready ${(ready / 60).toFixed(0)} min later; airborne ${up} s after the order`);
    expect(down).toBeLessThan(35 * 60); expect(ready).toBeGreaterThan(20 * 60); expect(ready).toBeLessThan(60 * 60); expect(up).toBeLessThan(90);
    w.run(900);
    expect(u.altitude).toBeGreaterThan(25000 * FOOT); expect(distance(u.pos, w.unit('cv')!.pos)).toBeLessThan(150 * NM);
  });

  it('brings a stream of twelve down one at a time', () => {
    const w = duel([FORD, ...Array.from({ length: 12 }, (_, i) => jet(i, { ...destination(HERE, i * 30, 60 * NM), ...air, fuelFraction: 0.5 }))]), jets = w.units.slice(1);
    for (const u of jets) tell(w, u.id, { type: 'land' });
    const downs: number[] = [];
    for (let t = 0; t < 5400 && downs.length < 12; t++) { w.step(); if (jets.filter((u) => u.status === 'landed').length > downs.length) downs.push(w.time); }
    const gaps = downs.slice(1).map((t, i) => t - downs[i]!);
    console.log(`  twelve F/A-18Es from 60 nm: all down in ${(downs[11]! / 60).toFixed(0)} min, closest gap ${Math.min(...gaps)} s, lowest fuel ${Math.min(...jets.map((u) => Math.round((100 * u.fuel) / w.performance(u).get('fuelCapacity'))))}% before refuelling`);
    expect(downs.length).toBe(12); expect(Math.min(...gaps)).toBeGreaterThan(40);
  });

  it('turns aircraft back in time, from any distance, and leaves them out only if told to', () => {
    const run = (seed: number, stay: boolean) => {
      const w = duel([{ ...FORD, speedKn: 20 }, jet(1, { ...north(10 * NM), ...air, course: (seed * 37) % 360, fuelFraction: 0.3 + (seed % 8) / 10 })], { seed }), u = w.unit('j1')!;
      tell(w, 'j1', { type: 'course', course: u.course }); if (stay) tell(w, 'j1', { type: 'standing', returnToBase: false });
      until(w, () => u.status !== 'active', 5 * 3600);
      const e = w.events.find((x) => x.kind === 'landed');
      return { state: u.status, fuel: e ? Number(/with (\d+)%/.exec(e.text)![1]) : 0 };
    };
    const back = Array.from({ length: 30 }, (_, i) => run(i + 1, false)), out = Array.from({ length: 5 }, (_, i) => run(i + 1, true)), fuels = back.map((x) => x.fuel);
    console.log(`  30 F/A-18Es flown straight out until fuel turned them back: ${back.filter((x) => x.state === 'landed').length} landed, with ${Math.min(...fuels)}-${Math.max(...fuels)}% fuel; told to stay out: ${out.filter((x) => x.state === 'lost').length} of 5 lost`);
    expect(back.every((x) => x.state === 'landed')).toBe(true); expect(Math.min(...fuels)).toBeGreaterThan(3); expect(out.every((x) => x.state === 'lost')).toBe(true);
  });

  it('flies a whole mission from the deck and back', () => {
    const w = duel([FORD, jet(1, { landed: true }), jet(2, { landed: true })]), a = w.unit('j1')!, b = w.unit('j2')!;
    const spec = { kind: 'transit' as const, unitIds: ['j1', 'j2'], route: [north(100 * NM)] };
    expect(w.planMission('US', spec).problems.filter((p) => p.level !== 'info')).toEqual([]);
    expect(w.issue({ side: 'US', plan: { type: 'mission', spec } }).ok).toBe(true);
    let far = 0;
    const t = until(w, () => { far = Math.max(far, distance(a.pos, HERE)); return w.time > 900 && a.status === 'landed' && b.status === 'landed'; }, 7200);
    console.log(`  two F/A-18Es ordered from the deck to a point 100 nm out: got ${(far / NM).toFixed(0)} nm out, both back aboard after ${(t / 60).toFixed(0)} min`);
    expect(far / NM).toBeGreaterThan(98); expect(t).toBeLessThan(7200);
  });

  it('refuses what cannot be done', () => {
    const w = duel([FORD, { id: 'field', type: 'kadena', side: 'US', ...north(50 * NM) }, { id: 'x', type: 'f-35a', side: 'US', ...air }, { id: 'foe', type: 'longtian', side: 'PRC', ...north(90 * NM) }, jet(1, { landed: true })]);
    expect(tell(w, 'x', { type: 'land', baseId: 'cv' }).ok).toBe(false); // no hook for a carrier
    expect(tell(w, 'x', { type: 'land' }).ok).toBe(false);
    expect(tell(w, 'x', { type: 'land', baseId: 'foe' }).ok).toBe(false);
    expect(tell(w, 'x', { type: 'land', baseId: 'field' }).ok).toBe(true);
    expect(tell(w, 'j1', { type: 'course', course: 90 }).ok).toBe(false); // still on deck
    expect(tell(w, 'field', { type: 'course', course: 90 }).ok).toBe(false);
  });

  it('repeats exactly, at any pace and from the command log', () => {
    const make = () => new Sim({ seed: 4, scenario, sheets: SHEETS, terrain: realMap() });
    const orders = (w: World) => { tell(w, 'argonaut-301', { type: 'launch' }); tell(w, 'mace-201', { type: 'land' }); };
    const a = make(), b = make(), c = make();
    orders(a); orders(b); a.run(5400); for (let i = 0; i < 90; i++) b.run(60);
    for (const { tick: _, ...cmd } of a.commands) c.issue(cmd);
    c.run(5400);
    expect(a.unit('mace-201')!.homeId).toBe('kadena'); expect(a.events.some((e) => e.kind === 'landed')).toBe(true);
    expect(b.snapshot()).toBe(a.snapshot()); expect(c.snapshot()).toBe(a.snapshot());
  });
});
