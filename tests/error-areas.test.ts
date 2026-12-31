import { describe, expect, it } from 'vitest';
import { type LatLon, bearing, distance, turnBetween } from '../src/sim/geo';
import { KNOT } from '../src/sim/measure';
import type { Contact } from '../src/sim/picture';
import { World } from '../src/sim/world';
import { SHEETS, nm, realMap, record, scenario } from './helpers';


const inside = (e: NonNullable<Contact['estimate']>, truth: LatLon): boolean => {
  const d = distance(e.pos, truth), a = (turnBetween(e.angle, bearing(e.pos, truth)) * Math.PI) / 180;
  return ((d * Math.cos(a)) / e.a) ** 2 + ((d * Math.sin(a)) / e.b) ** 2 <= 1;
};
/** For tests only: which true unit a contact is. */
const truthOf = (w: World, side: string, c: Contact) => {
  const tracks = (w as unknown as { sensing: { picture(s: string): { tracks: { id: number; truthId: string }[] } } }).sensing.picture(side).tracks;
  return w.unit(tracks.find((t) => t.id === c.id)!.truthId)!;
};
const median = (x: number[]) => x.slice().sort((a, b) => a - b)[Math.floor(x.length / 2)] ?? NaN;

describe('error areas', () => {
  it.each(['radars on', 'as the scenario starts'] as const)('holds the truth inside its error areas, %s', (how) => {
    const setting = how === 'radars on' ? { ...scenario, units: scenario.units.map((u) => ({ ...u, ...(u.side === 'US' ? { radar: true } : {}) })) } : scenario;
    const tally = new Map<string, { in: number; n: number; size: number[]; off: number[] }>();
    for (let seed = 1; seed <= 20; seed++) {
      const w = new World({ seed, scenario: setting, sheets: SHEETS, terrain: realMap() });
      w.issue({ side: 'US', unitId: 'ddg-115', order: { type: 'route', points: [{ lat: 25.5, lon: 126.4 }, { lat: 25.9, lon: 126 }] } });
      w.issue({ side: 'US', unitId: 'ddg-115', order: { type: 'speed', speed: 14 * KNOT } });
      w.run(300);
      w.issue({ side: 'US', unitId: 'ddg-115', order: { type: 'towedArray', out: true } });
      for (let k = 0; k < 14; k++) {
        w.run(500);
        for (const side of ['US', 'PRC']) for (const c of w.contacts(side)) {
          if (!c.estimate) continue;
          const name = c.lost ? 'lost, carried forward' : c.estimate.method, t = tally.get(name) ?? { in: 0, n: 0, size: [], off: [] };
          tally.set(name, t); t.n++;
          const truth = truthOf(w, side, c).pos;
          if (inside(c.estimate, truth)) t.in++;
          t.size.push(nm(c.estimate.a)); t.off.push(nm(distance(c.estimate.pos, truth)));
        }
      }
    }
    for (const [name, t] of tally) console.log(`  ${name}: ${((100 * t.in) / t.n).toFixed(0)}% of ${t.n} inside; ellipse half-length ${median(t.size).toFixed(1)} nm, true error ${median(t.off).toFixed(1)} nm (middle values)`);
    const all = [...tally.values()].reduce((s, t) => ({ in: s.in + t.in, n: s.n + t.n }), { in: 0, n: 0 });
    record('all contacts inside their ellipse', (100 * all.in) / all.n, undefined, '%');
    expect(all.in / all.n).toBeGreaterThan(0.8);
  }, 60000);
});
