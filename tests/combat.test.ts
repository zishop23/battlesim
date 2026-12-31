import { expect, it, vi } from 'vitest';
import { duel, HERE } from './helpers';
import { destination } from '../src/sim/geo';
import { NM, KNOT, FOOT } from '../src/sim/measure';
import { cruiseBurn } from '../src/sim/movement/air';
import type { Contact } from '../src/sim/picture';

function engagement(n: number, sub: boolean, decoy: boolean, seed: number, side = 'US') {
  const enemy = side === 'US' ? 'PRC' : 'US';
  const w = duel(
    [
      {
        id: 'target',
        side: enemy,
        type: sub ? 'type-093b' : enemy === 'US' ? 'ddg-51-flight-iia' : 'type-055',
        ...HERE,
        depthM: 100,
        course: 90,
      },
      ...Array.from({ length: n }, (_, i) => ({
        id: 's' + i,
        type: sub ? 'virginia-block-iii' : side === 'US' ? 'ddg-51-flight-iia' : 'type-055',
        side,
        ...destination(HERE, 270 + i * 0.05, (sub ? 2 : 16) * NM),
        course: 90,
        depthM: 100,
      })),
    ],
    { seed, likely: true },
  );
  const target = w.unit('target')!;
  if (!decoy) for (const b of target.arms!.bays) if (b.kind === 'dispenser') b.load = {};
  // Standardise the track for every launch, independent of the sensor suite.
  const fix = {
    id: 1,
    label: 'test',
    affiliation: 'hostile',
    domain: target.domain,
    altitude: target.altitude,
    estimate: { pos: { ...HERE }, speed: 0, course: 0 },
  } as Contact;
  vi.spyOn(w, 'contacts').mockReturnValue([fix]);
  for (let i = 0; i < n; i++) {
    const result = w.issue({
      side,
      unitId: 's' + i,
      order: {
        type: 'fire',
        track: 1,
        weapon: sub ? 'mk-48' : side === 'US' ? 'tomahawk-mst' : 'yj-18',
        count: 1,
      },
    });
    expect(result).toEqual({ ok: true });
  }
  w.run(sub ? 470 : 160);
  return w;
}
it('defends both sides and replays', () => {
  for (const side of ['PRC', 'US'])
    for (const n of [1, 4, 12]) {
      const w = engagement(n, false, true, 17, side);
      const a = w.unit('target')!.arms!;
      console.log(
        side,
        n,
        'incoming, intercepted',
        w.combat.state.kills,
        'hits',
        a.hits.length,
        'defence shots',
        w.events.filter((e) => e.unitId === 'target' && e.text.includes('fired')).length,
      );
      expect(w.combat.state.kills).toBeGreaterThan(0);
      if (n === 4) expect(w.snapshot()).toEqual(engagement(n, false, true, 17, side).snapshot());
    }
});
it('compares evasion with and without noisemakers', () => {
  const hits = [false, true].map((decoy) =>
    Array.from(
      { length: 20 },
      (_, i) => engagement(1, true, decoy, i + 1).unit('target')!.arms!.hits.length,
    ).reduce((a, b) => a + b),
  );
  console.log('torpedo hits of 20', hits);
  expect(hits[0]!).toBeGreaterThan(hits[1]!);
});
it('takes stores from the base and reduces cruise range', () => {
  const w = duel([
    { type: 'kadena', id: 'base', side: 'US' },
    { id: 'jet', type: 'f-35a', side: 'US', landed: true, base: 'base' },
  ]);
  const jet = w.unit('jet')!,
    stock = w.unit('base')!.arms!.stock;
  const range = () => (jet.fuel * 450 * KNOT) / cruiseBurn(jet, w.performance(jet), 30000 * FOOT, 450 * KNOT) / NM;
  const clean = range();
  const load = (kit: string) => w.issue({ side: 'US', unitId: 'jet', order: { type: 'load', kit } });
  expect(load('full').ok).toBe(true);
  console.log('clean vs full nm', clean, range());
  expect(range()).toBeLessThan(clean);
  expect(w.unit('base')!.arms!.stock['aim-120d']).toBe(stock['aim-120d']! - 8);
  expect(load('empty').ok).toBe(true);
  expect(w.unit('base')!.arms!.stock).toEqual(stock);
});
it('exchanges packed cells before sailing and enforces hold on a charted target', () => {
  const w = duel([
    { id: 'ship', side: 'US', type: 'ddg-51-flight-iia', ...HERE },
    { id: 'field', side: 'PRC', type: 'longtian', ...destination(HERE, 90, 35 * NM) },
  ]);
  const ship = w.unit('ship')!,
    bay = ship.arms!.bays[0]!;
  const swap = () =>
    w.issue({ side: 'US', unitId: 'ship', order: { type: 'exchange', bay: bay.id, from: 'sm-6', to: 'essm' } });
  const before = bay.load.essm!;
  expect(swap().ok).toBe(true);
  expect(bay.load.essm).toEqual(before + 4);
  const fire = () =>
    w.issue({ side: 'US', unitId: 'ship', order: { type: 'fire', weapon: 'tomahawk', count: 1, track: -1 } });
  ship.standing.weapons = 'hold';
  expect(fire().ok).toBe(false);
  ship.standing.weapons = 'tight';
  expect(fire().ok).toBe(true);
  w.step();
  expect(swap().ok).toBe(false);
  expect(w.combat.state.rounds.length).toBe(1);
  w.run(330);
  expect(w.combat.state.rounds.length).toBe(0);
  expect(w.unit('field')!.status).toBe('lost');
});

it('honours hold with defensive fire allowed, disables defence on request and spends finite ammunition', () => {
  for (const allow of [true, false]) {
    const w = duel([
      { id: 'defender', side: 'US', type: 'ddg-51-flight-iia', ...HERE, selfDefence: allow, weapons: 'hold' },
      { id: 'launcher', side: 'PRC', type: 'type-055', ...destination(HERE, 270, 16 * NM) },
    ]);
    vi.spyOn(w, 'contacts').mockReturnValue([
      {
        id: 2,
        domain: 'surface',
        affiliation: 'hostile',
        estimate: { pos: HERE, speed: 0, course: 0 },
      } as Contact,
    ]);
    const fire = () =>
      w.issue({ side: 'PRC', unitId: 'launcher', order: { type: 'fire', weapon: 'yj-18', count: 2, track: 2 } });
    expect(w.issue({ side: 'PRC', unitId: 'launcher', order: { type: 'doctrine', pair: true } }).ok).toBe(true);
    expect(fire().ok).toBe(true);
    w.run(6);
    expect(w.events.filter((e) => e.unitId === 'launcher' && e.text.includes('fired'))).toHaveLength(2);
    expect(w.events.some((e) => e.unitId === 'defender' && e.text.includes('fired'))).toBe(allow);
  }
});

it('launches a loaded aircraft, uses the matching countermeasure and consumes stores', () => {
  for (const [weapon, lure] of [
    ['aim-120d', 'chaff'],
    ['aim-9x', 'flare'],
  ] as const) {
    const w = duel([
      { id: 'base', type: 'kadena', side: 'US', ...HERE },
      { id: 'jet', type: 'f-35a', base: 'base', landed: true, side: 'US', ...HERE },
      {
        id: 'other',
        type: 'j-16',
        side: 'PRC',
        speedKn: 350,
        course: 270,
        altitudeFt: 1500,
        ...destination(HERE, 90, 6 * NM),
      },
    ]);
    const unitId = 'jet',
      side = 'US';
    expect(w.issue({ side, unitId, order: { type: 'load', kit: 'full' } }).ok).toBe(true);
    expect(w.issue({ side, unitId, order: { type: 'launch' } }).ok).toBe(true);
    w.run(2);
    const t = w.unit('other')!;
    vi.spyOn(w, 'contacts').mockImplementation(() => [
      {
        id: 1,
        domain: 'air',
        affiliation: 'hostile',
        altitude: t.altitude,
        estimate: { pos: t.pos, course: t.course, speed: t.speed },
      } as Contact,
    ]);
    const rack = w.unit('jet')!.arms!.bays.find((b) => b.id === 'pylons')!;
    const count = rack.load[weapon]!;
    expect(w.issue({ side, unitId, order: { type: 'fire', track: 1, count: 1, weapon } })).toEqual({ ok: true });
    w.run(25);
    expect(rack.load[weapon]).toBe(count - 1);
    expect(w.events.some((e) => e.unitId === 'other' && e.text.toLowerCase().includes(lure))).toBe(true);
  }
});
