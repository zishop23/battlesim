import { it, expect } from 'vitest';
import { duel, HERE } from './helpers';
import { destination } from '../src/sim/geo';
import { layout } from '../src/sim/strikes';
import { NM } from '../src/sim/measure';
it('checks Echo route limits, timed orbits and finite jammer power', () => {
  let completed = 0,
    transmit = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const w = duel(
      [
        { id: 'base', type: 'kadena', side: 'US', ...HERE },
        { id: 'jet', type: 'f-35a', side: 'US', ...HERE, base: 'base', landed: true },
        { id: 'rx', type: 'type-055', side: 'PRC', ...destination(HERE, 90, 32 * NM) },
      ],
      { seed },
    );
    expect(w.issue({ side: 'US', unitId: 'jet', order: { type: 'load', kit: 'echo-j' } }).ok).toBe(true);
    const s = layout(w.unit('jet')!, 'decoy carrier', [
      { ...destination(HERE, 90, 70 * NM), time: { h: 300 }, altitude: 3000 },
    ]);
    const pt = { ...destination(HERE, 90, 42000), speed: 500, altitude: 2000, loiter: 60 };
    s.route[0]!.release = {
      weapon: 'echo-j',
      count: 1,
      profile: 'route',
      signature: 'B-52H',
      route: [pt, { ...destination(HERE, 90, 60000), speed: 210, altitude: 4000 }],
      at: { h: -200 },
      jam: { from: -175, until: -145, width: 360, heading: 0 },
    };
    expect(w.strikes.check('US', 300, [s]).problems.some((x) => x.text.includes('limits'))).toBe(true);
    pt.speed = 200;
    expect(w.issue({ side: 'US', plan: { type: 'package', hour: 300, specs: [s] } })).toEqual({ ok: true });
    let orbit = 0;
    for (let t = 1; t <= 510; t++) {
      w.step();
      const d = w.strikes.state.drones[0];
      if (!d) continue;
      expect(d.echo).toBe(18);
      if (d.orbit > 0) orbit++;
      const power = w.strikes.interference(w.unit('rx')!);
      if (power > 0) {
        transmit++;
        expect(power).toBeLessThanOrEqual(5);
      }
    }
    const d = w.strikes.state.drones[0]!;
    if (orbit === 60 && !d.route.length) completed++;
  }
  console.log('8 Echo-J flights: completed routes with 60 s loiter', completed, 'transmitting seconds', transmit);
  expect(completed).toBe(8);
  expect(transmit).toBe(240);
});
