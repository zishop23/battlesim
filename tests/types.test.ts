import { describe, expect, it } from 'vitest';
import { FOOT, KNOT, NM } from '../src/sim/measure';
import { SHEETS, lone, sheet } from './helpers';

/** Still-air range on internal fuel with 10% left, nautical miles: published, or estimated from a published combat radius. */
const RANGE: Record<string, number> = { 'f-35a': 1600, 'f-35c': 1700, 'j-20': 1750, 'b-2': 6000, 'b-52h': 7600, 'kc-46a': 6350, 'h-6k': 3300 };

describe('types', () => {
  it('has the types step 4a asks for, each with its own outline', () => {
    for (const id of ['cvn-78-ford', 'cvn-68-nimitz', 'f-35c', 'f-35a', 'fa-18f', 'ea-18g', 'virginia-block-iii', 'los-angeles-688i', 'b-2', 'b-52h', 'kc-46a', 'type-055', 'type-054a', 'type-093b', 'type-039a', 'j-20', 'h-6k']) expect(sheet(id), id).toBeTruthy();
    expect(new Set(SHEETS.map((s) => JSON.stringify(s.silhouette.parts))).size).toBe(SHEETS.length);
    for (const s of SHEETS) {
      const y = s.silhouette.parts.filter((p) => p.role === 'hull').flatMap((p) => (p.half ?? p.full)!.map((q) => q[1]));
      expect(Math.abs((Math.max(...y) - Math.min(...y)) / s.silhouette.length - 1), s.id).toBeLessThan(0.08);
    }
  });

  it('flies each aircraft its published range', () => {
    for (const s of SHEETS.filter((x) => x.domain === 'air')) {
      const kn = s.figures['cruiseSpeed']!.value, ft = s.figures['cruiseAltitude']!.value;
      const { world, u, order } = lone({ type: s.id, speedKn: kn, altitudeFt: ft });
      order({ type: 'course', course: 90 });
      let d = 0, low = Infinity, slow = Infinity;
      const full = u.fuel;
      while (u.fuel > 0.1 * full) { world.step(); d += u.speed; low = Math.min(low, u.altitude); slow = Math.min(slow, u.speed); }
      const want = RANGE[s.id];
      console.log(`  ${s.shortName}, cruising at ${kn} kn and ${ft} ft: ${(d / NM).toFixed(0)} nm${want ? ` (reference ${want})` : ''}`);
      expect(low, `${s.id} holds its height`).toBeGreaterThan((ft - 500) * FOOT); expect(slow, `${s.id} holds its speed`).toBeGreaterThan((kn - 5) * KNOT);
      if (want) { expect(d / NM / want).toBeGreaterThan(0.9); expect(d / NM / want).toBeLessThan(1.1); }
    }
  });

  it('sails each new ship: time to speed, and carriers without a fuel limit', () => {
    for (const id of ['cvn-78-ford', 'cvn-68-nimitz', 'type-055']) {
      const { world, u, order } = lone({ type: id });
      order({ type: 'course', course: 90 }); order({ type: 'speed', speed: 30 * KNOT });
      let t = 0; while (u.speed < 29 * KNOT && t < 3000) { world.step(); t++; }
      const before = u.fuel; world.run(24 * 3600);
      console.log(`  ${sheet(id).shortName}: 0 to 29 kn in ${(t / 60).toFixed(1)} min; fuel used in a day at 30 kn ${((100 * (before - u.fuel)) / world.performance(u).get('fuelCapacity')).toFixed(0)}%`);
      expect(t).toBeLessThan(900);
      if (id.startsWith('cvn')) expect(u.fuel).toBe(before); else expect(u.fuel).toBeLessThan(before);
    }
  });
});
