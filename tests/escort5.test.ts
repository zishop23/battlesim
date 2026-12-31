import { it, expect } from 'vitest';
import { duel, HERE } from './helpers';
import { destination, distance } from '../src/sim/geo';
import { NM, KNOT } from '../src/sim/measure';
import { layout } from '../src/sim/strikes';
it('holds stations after a delay and reroute while keeping doctrine', () => {
  for (const mode of ['close', 'sweep', 'high', 'patrol'] as const) {
    const gaps: number[] = [];
    for (let seed = 1; seed <= 8; seed++) {
      const common = { side: 'US', altitudeFt: 20000, course: 90, speedKn: 380 };
      const w = duel(
        [
          { id: 'a', type: 'b-52h', ...common, ...HERE },
          { id: 'e', type: 'fa-18e', ...common, ...destination(HERE, 270, 2 * NM) },
        ],
        { seed },
      );
      const lead = w.unit('a')!,
        u = w.unit('e')!,
        s = layout(u, 'escort', [destination(HERE, 90, 80 * NM)]);
      s.escortId = 'a';
      s.escort = { mode, distance: (mode === 'close' ? 2 : 10) * NM, angle: 180, above: 1400 };
      s.weapons = 'hold';
      s.finish = { h: 1500 };
      if (mode === 'patrol') {
        s.station = destination(HERE, 90, 45 * NM);
        s.onStation = { h: 0 };
      }
      expect(w.issue({ side: 'US', plan: { type: 'package', hour: 500, specs: [s] } })).toEqual({ ok: true });
      const order = (speed: number) =>
        w.issue({ side: 'US', unitId: 'a', order: { type: 'speed', speed: speed * KNOT } });
      w.run(360);
      order(320);
      w.run(180);
      w.issue({
        side: 'US',
        unitId: 'a',
        order: { type: 'route', points: [destination(lead.pos, 130, 180 * NM)] },
      });
      w.run(300);
      order(380);
      w.run(360);
      expect(u.standing.weapons).toBe('hold');
      if (mode === 'patrol') {
        gaps.push(distance(u.pos, s.station!) / NM);
        continue;
      }
      if (mode === 'high') expect(u.altitude - lead.altitude).toBeCloseTo(1400, -1);
      const expected = destination(lead.pos, lead.course + (mode === 'sweep' ? 0 : 180), s.escort.distance);
      gaps.push(distance(expected, u.pos) / NM);
    }
    console.log(mode, '8 seeds: final error nm (patrol: radius)', Math.min(...gaps), Math.max(...gaps));
    expect(Math.max(...gaps)).toBeLessThan(mode === 'patrol' ? 15 : 1);
  }
});
