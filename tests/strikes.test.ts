import { expect, it } from 'vitest';
import { duel, HERE } from './helpers';
import { destination } from '../src/sim/geo';
import { NM } from '../src/sim/measure';
import { layout, profiles } from '../src/sim/strikes';
import type { MissionSpec } from '../src/sim/missions/types';
import type { World } from '../src/sim/world';
const east = (nm: number) => destination(HERE, 90, nm * NM);
function start(w: World, hour: number, ...specs: MissionSpec[]) {
  const r = w.issue({ side: 'US', plan: { type: 'package', hour, specs } });
  if (!r.ok) throw new Error(r.reason);
}
function ship(seed: number) {
  const w = duel(
    [
      { id: 'ship', type: 'ddg-51-flight-iia', side: 'US', ...HERE, course: 90, speedKn: 18 },
      { id: 'field', type: 'longtian', side: 'PRC', ...east(35) },
    ],
    { seed },
  );
  const s = layout(w.unit('ship')!, 'striker', [east(2)]);
  s.route[0]!.release = { weapon: 'tomahawk', count: 1, track: -1 };
  return { w, s };
}
it('checks store count and orders before starting, then measures place release and flight', () => {
  const errors: number[] = [],
    flights: number[] = [];
  for (let seed = 1; seed <= 12; seed++) {
    const { w, s } = ship(seed);
    const r = s.route[0]!.release!;
    r.count = 30;
    expect(w.issue({ side: 'US', plan: { type: 'package', hour: 420, specs: [s] } }).ok).toBe(false);
    expect(w.missions.all).toHaveLength(0);
    r.count = 1;
    s.weapons = 'hold';
    expect(w.strikes.check('US', 420, [s]).problems.some((x) => x.text.includes('prohibit'))).toBe(true);
    s.weapons = 'tight';
    const result = w.strikes.check('US', 420, [s]);
    const eta = result.events.find((e) => e.what.includes('ETA'))!.time;
    start(w, 420, s);
    w.run(500);
    const shot = w.events.find((e) => e.text.includes('fired Tomahawk'));
    expect(shot).toBeDefined();
    errors.push(shot!.tick - 420);
    while (w.combat.state.rounds.length && w.time < 900) w.step();
    flights.push(Math.round(w.time - eta));
  }
  console.log('12 ship releases signed seconds', errors, 'flight end vs first ETA', flights);
  expect(Math.max(...errors.map(Math.abs))).toBeLessThanOrEqual(60);
  expect(Math.max(...flights.map(Math.abs))).toBeLessThanOrEqual(60);
});
it('moves pending clock releases with H, honours abort and rechecks hold', () => {
  for (const mode of ['go', 'hold', 'abort']) {
    const { w, s } = ship(5);
    s.route[0]!.release!.at = { h: -120 };
    start(w, 420, s);
    w.run(30);
    w.issue({ side: 'US', plan: { type: 'hHour', at: 450 } });
    if (mode === 'hold') w.issue({ side: 'US', unitId: 'ship', order: { type: 'standing', weapons: 'hold' } });
    if (mode === 'abort') w.issue({ side: 'US', plan: { type: 'cancel', missionId: w.missions.all[0]!.id } });
    w.run(350);
    expect(w.events.filter((e) => e.text.includes('fired Tomahawk')).map((e) => e.tick)).toEqual(
      mode === 'go' ? [330] : [],
    );
  }
});
it('measures opposing picture only, four profiles across seeded runs', () => {
  for (const profile of profiles) {
    const counts: Record<string, number> = {};
    for (let seed = 1; seed <= 12; seed++) {
      const w = duel(
        [
          { id: 'base', type: 'kadena', side: 'US', ...HERE },
          { id: 'jet', type: 'f-35a', side: 'US', ...HERE, base: 'base', landed: true },
          { id: 'observer', type: 'type-055', side: 'PRC', ...east(32) },
        ],
        { seed },
      );
      expect(w.issue({ side: 'US', unitId: 'jet', order: { type: 'load', kit: 'echo' } }).ok).toBe(true);
      const s = layout(w.unit('jet')!, 'decoy carrier', [{ ...east(70), time: { h: 300 }, altitude: 3000 }]);
      s.route[0]!.release = { weapon: 'echo', profile, count: 1, route: [east(64)], at: { h: -200 } };
      start(w, 300, s);
      w.run(101);
      expect(w.strikes.state.drones.length).toBe(1);
      w.run(168);
      // Match the object for scoring only. Classification comes from the delivered contact.
      const id = w['sensing'].picture('PRC').tracks.find((t) => t.truthId.startsWith('echo:'))?.id;
      const track = w.contacts('PRC').find((c) => c.id === id);
      const label = track ? (track.category ?? 'unknown') : 'unseen';
      counts[label] = (counts[label] ?? 0) + 1;
      expect(track?.typeId).toBeUndefined();
    }
    console.log(profile, counts);
    expect(
      counts[profile === 'cruise' ? 'missile' : profile === 'pop-up' ? 'decoy' : 'fighter'] ?? 0,
    ).toBeGreaterThan(0);
  }
});
it('bounds jamming by sector, time and cancellation, flags conflicts', () => {
  const w = duel([
    { id: 'jam', type: 'ea-18g', side: 'US', ...HERE, course: 90, altitudeFt: 20000, speedKn: 400 },
    { id: 'wing', type: 'fa-18e', side: 'US', ...HERE, course: 90, altitudeFt: 20000, speedKn: 400 },
    { id: 'radar', type: 'type-055', side: 'PRC', ...east(40) },
  ]);
  const s = layout(w.unit('jam')!, 'jammer', [{ ...east(60), time: { h: 300 }, altitude: 6000 }]);
  const wing = layout(w.unit('wing')!, 'escort', [{ ...east(60), time: { h: 300 }, altitude: 6000 }]);
  s.task!.jam = { from: -10, until: 10, heading: 90, width: 80 };
  expect(w.strikes.check('US', 100, [s, wing]).problems.some((p) => p.text.includes('shared airspace'))).toBe(
    true,
  );
  start(w, 100, s);
  let seconds = 0;
  for (let t = 1; t <= 115; t++) {
    w.step();
    if (w.strikes.interference(w.unit('radar')!) > 0) seconds++;
  }
  console.log('window active seconds', seconds);
  expect(seconds).toBe(20);
  const early = duel([
    { id: 'jam', type: 'ea-18g', side: 'US', ...HERE, course: 90, altitudeFt: 20000, speedKn: 400 },
    { id: 'radar', type: 'type-055', side: 'PRC', ...east(-40) },
  ]);
  start(early, 100, s);
  early.run(95);
  expect(early.strikes.state.jamming.length).toBe(1);
  expect(early.strikes.interference(early.unit('radar')!)).toBe(0);
  early.issue({ side: 'US', plan: { type: 'cancel', missionId: early.missions.all[0]!.id } });
  early.step();
  expect(early.strikes.state.jamming).toHaveLength(0);
});

it('reserves a package tanker before receiver checks even when listed last', () => {
  const errors = [];
  for (let seed = 1; seed <= 4; seed++) {
    const w = duel(
      [
        { id: 't', type: 'kc-46a', side: 'US', base: 'k', landed: true },
        { id: 'a', type: 'f-35a', side: 'US', base: 'k', landed: true },
        { id: 'k', type: 'kadena', side: 'US' },
      ],
      { seed },
    );
    const station = east(385);
    const tanker: MissionSpec = {
      kind: 'tanker',
      name: 'support',
      task: { role: 'tanker' },
      unitIds: ['t'],
      route: [],
      station,
      onStation: { h: 0 },
      finish: { h: 5400 },
    };
    const jet: MissionSpec = {
      kind: 'transit',
      name: 'receiver',
      task: { role: 'escort' },
      unitIds: ['a'],
      route: [{ ...station, time: { h: 0 }, refuel: { tankerId: 't' } }, east(450)],
    };
    const check = w.strikes.check('US', 5400, [jet, tanker]);
    const predicted = check.plans.get('a')!.meetings[0]!;
    expect(predicted).toBeDefined();
    start(w, 5400, jet, tanker);
    w.run(6600);
    const event = w.events.find((e) => e.kind === 'refuelled' && e.text.startsWith('receiver'));
    expect(event).toBeDefined();
    errors.push(Math.round(event!.tick - predicted.end));
  }
  console.log('4 tanker completion errors (s)', errors);
  expect(Math.max(...errors.map(Math.abs))).toBeLessThan(180);
});
it('aborts queued rounds without deleting airborne stores and replays package commands', () => {
  function trial() {
    const { w, s } = ship(17);
    s.route[0]!.release!.at = { h: -360 };
    s.route[0]!.release!.count = 2;
    start(w, 420, s);
    w.run(65);
    expect(w.combat.state.rounds.length).toBe(1);
    w.issue({ side: 'US', plan: { type: 'cancel', missionId: w.missions.all[0]!.id } });
    w.run(2);
    expect(w.combat.state.queue).toHaveLength(0);
    expect(w.combat.state.rounds).toHaveLength(1);
    return w;
  }
  const w = trial(),
    replay = ship(17).w;
  for (const order of w.commands) {
    replay.run(order.tick - replay.tick);
    expect(replay.issue(order).ok).toBe(true);
  }
  replay.run(w.tick - replay.tick);
  expect(replay.snapshot()).toEqual(w.snapshot());
});
it('blocks out-of-range releases, missing targets, unserviceable stores and mixed invalid packages before issuing orders', () => {
  const { s, w } = ship(7);
  const release = s.route[0]!.release!;
  release.track = -2;
  expect(w.strikes.check('US', 420, [s]).problems.some((x) => x.text.includes('fix'))).toBe(true);
  release.track = -1;
  const distant = duel([
    { id: 'ship', type: 'ddg-51-flight-iia', side: 'US', ...HERE, course: 90, speedKn: 18 },
    { id: 'field', type: 'longtian', side: 'PRC', ...east(1200) },
  ]);
  expect(distant.strikes.check('US', 420, [s]).problems.some((x) => x.text.includes('envelope'))).toBe(true);
  expect(w.issue({ side: 'US', plan: { type: 'package', hour: 420, specs: [s, s] } }).ok).toBe(false);
  expect(w.missions.all).toHaveLength(0);
  expect(w.missions.hHour.US).toBeUndefined();
  w.unit('ship')!.arms!.disabled = ['mount:vls-a', 'mount:vls-f'];
  expect(w.issue({ side: 'US', plan: { type: 'package', hour: 420, specs: [s] } }).ok).toBe(false);
});
