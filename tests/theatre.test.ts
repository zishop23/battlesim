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
import { distance, bearing, wrap180 } from '../src/sim/geo';
import { speed, weapons } from '../src/sim/combat';
function raid(seed: number, guards = 1) {
  const { w, reports } = setup(seed);
  reports.push(carrier(100));
  for (let i = 0; i < guards; i++) reports.push({ ...carrier(200), id: 102 + i, typeId: 'ddg-51-flight-iia' });
  w.step();
  return { w, reports };
}
it('coordinates a defended group raid', () => {
  for (let seed = 1; seed <= 3; seed++) {
    const { w, reports } = raid(seed);
    const h = w.missions.hHour.PRC!;
    const rounds = new Map<number, number>();
    let jam = 0;
    const dirs = new Map<string, number>();
    while (w.time < h + 10) {
      w.step();
      for (const r of w.combat.state.rounds)
        if (r.track === 101 && !rounds.has(r.id)) {
          const fix = reports[0]!.estimate!.pos;
          dirs.set(r.owner, bearing(fix, r.pos));
          rounds.set(r.id, w.time + distance(r.pos, fix) / speed(weapons.get(r.weapon)!) - h);
        }
      if (w.strikes.state.drones.some((d) => d.transmitting)) jam++;
    }
    const times = [...rounds.values()];
    console.log(
      seed,
      h,
      times.map(Math.round),
      [...dirs],
      jam,
      w.events.filter((x) => x.text.includes('released')).map((x) => x.text),
    );
    expect(rounds.size).toBe(12);
    expect(Math.abs(wrap180([...dirs.values()][0]! - [...dirs.values()][1]!))).toBeGreaterThan(30);
    expect(jam).toBe(191);
    expect(Math.max(...times) - Math.min(...times)).toBeLessThan(32);
    for (const id of dirs.keys())
      expect(
        w.unit(id)!.arms!.bays.reduce((n, b) => n + (b.load['yj-18'] ?? 0) + (b.load['yj-83'] ?? 0), 0),
      ).toBeGreaterThanOrEqual(2);
  }
});
it('cancels on degraded reports, adjusts to defence and replays', () => {
  for (let seed = 1; seed <= 3; seed++) {
    const run = () => {
      const { w, reports } = raid(seed);
      w.run(90);
      reports[0]!.estimate!.a = 30000;
      w.run(120);
      expect(w.commander!.theatre.operations.cancelled).toBe(1);
      expect(w.combat.state.rounds.filter((r) => r.track === 101)).toHaveLength(0);
      return w.snapshot();
    };
    expect(run() === run()).toBe(true);
    expect(raid(seed, 0).w.commander!.theatre.operations.committed).toBe(8);
    expect(raid(seed, 5).w.commander!.theatre.operations.committed).toBe(0);
  }
});
it('compares a timed mixed raid to the step 4a destroyer benchmark', () => {
  const c = carrier(100),
    pos = c.estimate!.pos;
  const units = scenario.units
    .filter((u) => ['ffg-530', 'ddg-119', 'ddg-115'].includes(u.id))
    .map((u) => (u.id === 'ddg-115' ? { ...u, ...pos, route: undefined, speedKn: 0 } : u));
  const w = new World({
    seed: 17,
    scenario: { ...scenario, units },
    sheets: SHEETS,
    terrain: realMap(),
    likelyValues: true,
    commander: firstWatch,
  });
  vi.spyOn(w, 'contacts').mockImplementation((side) =>
    side === 'PRC' ? [c, { ...carrier(100), id: 102, typeId: 'ddg-51-flight-iia' }] : [],
  );
  w.run(800);
  const hits = w.unit('ddg-115')!.arms!.hits.length;
  console.log('seed 17 vs DDG', w.combat.state.kills, hits, w.commander!.theatre.operations.committed);
  expect(w.commander!.theatre.operations.committed).toBe(12);
  expect(w.combat.state.kills).toBeGreaterThan(0);
});
it('does not depend on hidden movements for package design and respects readiness', () => {
  for (let seed = 1; seed <= 3; seed++) {
    const plan = (move: boolean) => {
      const { w, reports } = setup(seed);
      if (move) w.unit('ddg-115')!.pos = { lat: 22, lon: 135 };
      reports.push(carrier(100));
      w.step();
      return JSON.stringify(w.missions.all.map((m) => m.spec));
    };
    expect(plan(true)).toBe(plan(false));
    const { w, reports } = setup(seed);
    w.unit('j16-2')!.aboard!.state = 'servicing';
    w.unit('j16-2')!.aboard!.readyAt = 1000;
    reports.push(carrier(100));
    w.step();
    expect(w.commander!.theatre.operations.committed).toBe(8);
    expect(w.missions.all.some((m) => m.spec.task?.role === 'decoy carrier')).toBe(false);
  }
});
it('separates aligned ships, calls off movement when a report disappears and repeats a full raid', () => {
  for (let seed = 1; seed <= 3; seed++) {
    const { w, reports } = setup(seed);
    w.unit('ffg-530')!.pos = { lat: 25.5, lon: 125.57 };
    reports.push(carrier(100));
    w.step();
    const move = w.missions.all.find((m) => m.name === 'Separate approach');
    expect(move?.status).toBe('running');
    expect(w.commander!.theatre.operations.committed).toBe(0);
    reports.length = 0;
    w.run(20);
    expect(move?.status).toBe('cancelled');
    const run = () => {
      const r = raid(seed).w;
      r.run(700);
      expect(r.commander!.theatre.operations.committed).toBe(12);
      return r.snapshot();
    };
    expect(run() === run()).toBe(true);
  }
});
