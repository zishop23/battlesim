import { describe, expect, it } from 'vitest';
import { KNOT, NM } from '../src/sim/measure';
import { cavitationSpeed, depthOf, submarineNoise } from '../src/sim/movement/subsurface';
import { duel, HERE, lone, north, realMap } from './helpers';
import { distance } from '../src/sim/geo';

const BOATS = ['virginia-block-iii', 'los-angeles-688i', 'type-093b', 'type-039a'];
const ORDER = { side: 'US', unitId: 'u0' };

describe('submarines', () => {
  it('make the noise SUBSIM gives them', () => {
    // SUBSIM's own formula, written out again: base, quiet, cavitation and reactor figures from its SUBS table.
    const subsim: Record<string, [number, number, number, boolean]> = { 'virginia-block-iii': [120, 10, 12, true], 'type-093b': [129, 8, 11, true], 'type-039a': [117, 6, 9, false] };
    for (const type of BOATS) {
      const got = [5, 10, 15, 20].map((kn) => { const { world, u } = lone({ type, depthM: 150 }); u.speed = kn * KNOT; return submarineNoise(u, world.performance(u)); });
      const { world, u } = lone({ type, depthM: 150 });
      console.log(`  ${type} at 150 m, noise at 5, 10, 15, 20 kn: ${got.map((x) => x.toFixed(0)).join(', ')} dB; cavitates above ${(cavitationSpeed(world.performance(u), 150) / KNOT).toFixed(0)} kn`);
      const ref = subsim[type];
      if (ref) [5, 10, 15, 20].forEach((v, i) => {
        const [base, quiet, cav, nuclear] = ref, c = cav + 5;
        expect(got[i]!).toBeCloseTo(base + 20 * Math.log10(v / 5) + (v > quiet ? (v - quiet) * 1.3 : 0) + (v > c ? 12 + (v - c) * 0.8 : 0) + (nuclear && v > quiet * 1.5 ? 3 : 0), 1);
      });
    }
  });

  it('go down and come up, within test depth and the sea floor', () => {
    const { world, u, order } = lone({ type: 'virginia-block-iii', depthM: 60, speedKn: 10 });
    order({ type: 'depth', depth: 200 });
    let t = 0; while (depthOf(u) < 199 && t < 2000) { world.step(); t++; }
    console.log(`  Virginia, 60 to 200 m at 10 kn: ${t} s`);
    expect(t).toBeGreaterThan(80); expect(t).toBeLessThan(110); // SUBSIM: 1.6 m/s at 10 kn
    order({ type: 'depth', depth: 5000 });
    expect(-u.orderedAltitude).toBeCloseTo(world.performance(u).get('testDepth'), 5);

    // Real map: from deep water toward the East China Sea shelf it comes up with the bottom, then stops rather than ground.
    const run = lone({ type: 'type-039a', lat: 27.6, lon: 126.9, course: 300, speedKn: 10, depthM: 250 }, { terrain: realMap() });
    run.order({ type: 'depth', depth: 250 });
    let least = Infinity;
    for (let i = 0; i < 10 * 3600; i++) { run.world.step(); if (run.u.speed > 1) least = Math.min(least, run.world.env.waterDepth(run.u.pos) - depthOf(run.u)); }
    console.log(`  Type 039A ordered to 250 m and sent up the continental shelf: least water under it ${least.toFixed(0)} m, ends at ${depthOf(run.u).toFixed(0)} m`);
    expect(least).toBeGreaterThan(5);
  });

  it('run a battery down and charge it by snorkelling', () => {
    const hours = (kn: number) => { const { world, u } = lone({ type: 'type-039a', depthM: 100, speedKn: kn }); let h = 0; while (u.fuel > 0 && h < 240) { world.run(600); h += 1 / 6; } return { h, world, u }; };
    const slow = hours(4), fast = hours(20), mid = hours(10);
    console.log(`  Type 039A battery at 4 / 10 / 20 kn: ${slow.h >= 240 ? 'holds on its air-independent plant' : slow.h.toFixed(1)} / ${mid.h.toFixed(1)} / ${fast.h.toFixed(1)} h`);
    expect(slow.h).toBeGreaterThanOrEqual(240); expect(fast.h).toBeGreaterThan(0.8); expect(fast.h).toBeLessThan(1.3);
    fast.world.run(600);
    console.log(`  with a flat battery, ordered to 20 kn: ${(fast.u.speed / KNOT).toFixed(1)} kn, what its air-independent plant can carry`);
    expect(fast.u.speed / KNOT).toBeLessThan(5);
    const give = (order: Parameters<ReturnType<typeof lone>['order']>[0]) => fast.world.issue({ side: 'US', unitId: 'u', order });
    expect(give({ type: 'snorkel', on: true }).ok).toBe(false);
    give({ type: 'depth', depth: 0 }); fast.world.run(600);
    expect(give({ type: 'snorkel', on: true }).ok).toBe(true);
    fast.world.run(3600);
    console.log(`  after an hour's snorkelling: ${fast.u.fuel.toFixed(0)}%`);
    expect(fast.u.fuel).toBeGreaterThan(20);
    give({ type: 'depth', depth: 60 }); fast.world.run(60);
    expect(fast.u.snorkelling).toBe(false);
  });

  it('are found by sound and by their snorkel, never by radar when dived', () => {
    const first = (speedKn: number, d: number, snorkel = false) => {
      let held = 0, sub = 0;
      for (let seed = 1; seed <= 10; seed++) {
        const w = duel([{ type: 'type-039a', side: 'PRC', ...north(d * NM), speedKn, depthM: snorkel ? 18 : 130, course: 90, fuelFraction: 0.5 }, { type: 'ddg-51-flight-iia', side: 'US', speedKn: 8, course: 90, towedArray: true, emissions: 'navigation' }], { seed, weather: { seaState: 2, windKn: 8, windToward: 0, layer: 72 } });
        if (snorkel) w.issue({ side: 'PRC', unitId: 'u0', order: { type: 'snorkel', on: true } });
        w.run(1800);
        const c = w.contacts('US');
        if (c.length) held++;
        if (c.some((x) => x.methods.includes('radar'))) sub++;
      }
      return { held, radar: sub };
    };
    const rows = [first(5, 1), first(5, 6), first(16, 6), first(6, 12, true), first(6, 4, true)];
    console.log(`  destroyer finds a Type 039A in 30 min, 10 seeds: 5 kn at 1 nm ${rows[0]!.held}, 5 kn at 6 nm ${rows[1]!.held}, 16 kn at 6 nm ${rows[2]!.held}, snorkelling at 12 nm ${rows[3]!.held} and at 4 nm ${rows[4]!.held} (${rows[4]!.radar} of them on radar)`);
    expect(rows[1]!.held).toBeLessThan(rows[2]!.held); expect(rows[2]!.held).toBeGreaterThan(8); expect(rows[3]!.held).toBeGreaterThan(2); expect(rows[4]!.held).toBe(10); expect(rows[4]!.radar).toBeGreaterThan(0);
    expect(rows[0]!.radar + rows[1]!.radar + rows[2]!.radar).toBe(0);
  });

  it('hear ships and submarines as SUBSIM\'s do, less at speed', () => {
    const hears = (type: string, target: string, kn: number, own: number) => {
      let far = 0;
      for (let d = 1; d <= 30; d++) {
        const w = duel([{ type, side: 'US', speedKn: own, depthM: 130, towedArray: true, course: 90 }, { type: target, side: 'PRC', ...north(d * NM), speedKn: kn, course: 90, depthM: 130 }], { likely: true, weather: { seaState: 3, windKn: 12, windToward: 0, layer: 72 } });
        w.run(600);
        if (w.contacts('US').length) far = d; else if (d > far + 2) break;
      }
      return far;
    };
    const at = { ship: hears('virginia-block-iii', 'type-052d', 15, 6), fast: hears('virginia-block-iii', 'type-052d', 15, 20), shang: hears('virginia-block-iii', 'type-093b', 8, 6), yuan: hears('virginia-block-iii', 'type-039a', 5, 6) };
    console.log(`  Virginia at 6 kn below a 72 m layer hears: Type 052D at 15 kn ${at.ship} nm (${at.fast} when doing 20 kn itself), Type 093B at 8 kn ${at.shang}, Type 039A at 5 kn ${at.yuan}`);
    expect(at.ship).toBeGreaterThan(at.fast); expect(at.shang).toBeGreaterThan(at.yuan);
  });

  it('keep secrets: a contact becomes a submarine only once classified, and runs repeat', () => {
    const run = () => { const w = duel([{ type: 'los-angeles-688i', side: 'US', speedKn: 5, depthM: 130, towedArray: true, course: 90 }, { type: 'type-093b', side: 'PRC', ...north(5 * NM), speedKn: 10, depthM: 130, course: 90 }], { seed: 5 }); let early = true; for (let i = 0; i < 60; i++) { w.run(60); for (const c of w.contacts('US')) if (c.level < 2 && c.domain !== 'surface') early = false; } return { w, early }; };
    const a = run(), b = run();
    expect(a.early).toBe(true);
    expect(a.w.contacts('US')[0]?.domain).toBe('subsurface');
    expect(a.w.snapshot()).toBe(b.w.snapshot());
    expect(a.w.issue({ ...ORDER, order: { type: 'altitude', altitude: 100 } }).ok).toBe(false);
    expect(distance(a.w.units[0]!.pos, HERE)).toBeGreaterThan(4 * NM);
  });
});
