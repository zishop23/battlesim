import { expect, it, vi } from 'vitest';
import { World } from '../src/sim/world';
import { firstWatch } from '../src/sim/commander';
import type { Contact } from '../src/sim/picture';
import { scenario, SHEETS, realMap } from './helpers';
function setup(seed: number) {
  const w = new World({ seed, scenario, sheets: SHEETS, terrain: realMap(), commander: firstWatch });
  const reports: Contact[] = [];
  vi.spyOn(w, 'contacts').mockImplementation((side) => (side === 'PRC' ? reports : []));
  return { w, reports };
}
function carrier(a: number): Contact {
  return {
    id: 101,
    label: 'S101',
    domain: 'surface',
    category: 'warship',
    typeId: 'cvn-78-ford',
    level: 2,
    affiliation: 'hostile',
    firstSeen: 0,
    age: 1,
    lost: false,
    methods: [],
    altitude: 0,
    lines: [],
    estimate: {
      pos: { lat: 25, lon: 125.4 },
      a,
      b: 100,
      angle: 0,
      course: 0,
      speed: 0,
      speedError: 1,
      method: 'radar',
      stale: false,
    },
  };
}
it('patrols without a plot and searches a poor fix regardless of hidden movements', () => {
  for (let seed = 1; seed <= 5; seed++) {
    const run = (move: boolean) => {
      const { w, reports } = setup(seed);
      if (move) w.unit('ddg-115')!.pos = { lat: 22, lon: 135 };
      w.run(40);
      expect(w.missions.all.at(-1)?.spec.kind).toBe('patrol');
      reports.push(carrier(20000));
      w.run(60);
      expect(w.missions.all.at(-1)?.spec.kind).toBe('search');
      expect(w.missions.all.some((m) => m.packageId)).toBe(false);
      expect(w.commander!.shots).toBe(0);
      return JSON.stringify(w.missions.all.map((m) => m.spec));
    };
    expect(run(true)).toBe(run(false));
  }
});
