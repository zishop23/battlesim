import { expect, it, vi } from 'vitest';
import { World } from '../src/sim/world';
import { firstWatch } from '../src/sim/commander';
import { destination } from '../src/sim/geo';
import type { Contact } from '../src/sim/picture';
import { scenario, SHEETS, realMap } from './helpers';
const create = (seed: number) =>
  new World({ seed, scenario, sheets: SHEETS, terrain: realMap(), commander: firstWatch });
function plot(w: World): Contact {
  return {
    id: 987,
    label: 'A987',
    domain: 'air',
    level: 1,
    category: 'fighter',
    affiliation: 'hostile',
    firstSeen: 0,
    age: 0,
    lost: false,
    methods: [],
    altitude: 8000,
    lines: [],
    estimate: {
      pos: destination(w.unit('j16-1')!.pos, 90, 40000),
      a: 100,
      b: 100,
      angle: 0,
      course: 180,
      speed: 230,
      speedError: 10,
      method: 'radar',
      stale: false,
    },
  };
}
it('uses the same delivered report despite hidden movement, searches and resumes', () => {
  for (let seed = 1; seed <= 5; seed++) {
    const run = (move: boolean) => {
      const w = create(seed),
        jet = w.unit('j16-1')!,
        c = plot(w);
      if (move) w.unit('ddg-115')!.pos = { lat: 20, lon: 134 };
      let reports = [c];
      vi.spyOn(w, 'contacts').mockImplementation((side) => (side === 'PRC' ? reports : []));
      expect(w.unit('longtian')!.arms!.stock['pl-15']).toBe(394);
      w.step();
      expect(w.commander!.shots).toBe(1);
      expect(w.commander!.tasks[jet.id]?.pos).toEqual(c.estimate!.pos);
      const decision = JSON.stringify(w.commander);
      reports = [];
      w.run(20);
      expect(w.commander!.tasks[jet.id]?.searching).toBe(true);
      w.run(160);
      expect(w.commander!.tasks[jet.id]).toBeUndefined();
      expect(jet.nav).toMatchObject({ kind: 'route', loopFrom: 0 });
      expect(w.commands).toHaveLength(0);
      return decision;
    };
    expect(run(true)).toEqual(run(false));
  }
});
it('can be fooled by uncertain decoy reports but respects hold and neutral identification', () => {
  for (let seed = 1; seed <= 5; seed++) {
    const w = create(seed),
      c = plot(w);
    vi.spyOn(w, 'contacts').mockImplementation((side) => (side === 'PRC' ? [c] : []));
    c.category = 'decoy';
    c.confidence = 0.9;
    w.step();
    expect(w.commander!.tasks).toEqual({});
    c.confidence = 0.3;
    c.affiliation = 'neutral';
    w.run(20);
    expect(w.commander!.tasks).toEqual({});
    c.affiliation = 'hostile';
    w.issue({ side: 'PRC', unitId: 'j16-1', order: { type: 'standing', weapons: 'hold' } });
    w.run(20);
    expect(w.commander!.tasks['j16-1']).toBeDefined();
    expect(w.commander!.shots).toBe(0);
    w.issue({ side: 'PRC', unitId: 'j16-1', order: { type: 'standing', weapons: 'tight' } });
    w.run(20);
    expect(w.commander!.shots).toBe(1);
  }
});
it('replays First Watch with real sensors', () => {
  const run = (seed: number) => {
    const w = create(seed);
    w.run(600);
    console.log(seed, w.commander!.shots, Object.keys(w.commander!.tasks).length, w.contacts('PRC').length);
    return w.snapshot();
  };
  for (let seed = 1; seed <= 3; seed++) expect(run(seed) === run(seed)).toBe(true);
});
