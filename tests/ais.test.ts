import { describe, expect, it } from 'vitest';
import { CALM } from '../src/sim/environment';
import { destination, distance } from '../src/sim/geo';
import { KNOT, NM } from '../src/sim/measure';
import { World } from '../src/sim/world';
import { DDG, HERE, SHEETS, duel, nm, realMap, record, scenario } from './helpers';

const at = (brg: number, miles: number) => { const p = destination(HERE, brg, miles * NM); return { lat: p.lat, lon: p.lon }; };
const watcher = { type: DDG.id, side: 'US', radar: false };

describe('AIS', () => {
  it('reaches to about the radio horizon and no further', () => {
    const heard = [10, 20, 30, 35, 40, 45, 50, 60, 80].map((miles) => {
      let n = 0;
      for (let seed = 1; seed <= 40; seed++) {
        const w = duel([watcher, { type: 'vlcc', side: 'neutral', radar: false, ...at(40, miles) }], { seed });
        w.run(120);
        if (w.contacts('US').some((c) => c.methods.includes('AIS'))) n++;
      }
      return [miles, n / 40] as const;
    });
    console.log(`  destroyer hears a tanker's AIS within 2 min, 40 seeds: ${heard.map(([m, p]) => `${m} nm ${(100 * p).toFixed(0)}%`).join(', ')}`);
    expect(heard[1]![1]).toBe(1); expect(heard.at(-1)![1]).toBe(0);
  });

  it('gives name, type, place, course and speed', () => {
    const w = duel([watcher, { type: 'valemax', side: 'neutral', name: 'MV Test', radar: false, course: 200, speedKn: 13, ...at(40, 15) }]);
    w.run(300);
    const c = w.contacts('US')[0]!, e = c.estimate!;
    expect(c).toMatchObject({ level: 3, typeId: 'valemax', name: 'MV Test', affiliation: 'neutral' });
    record('AIS position error', distance(e.pos, w.units[1]!.pos), undefined, 'm');
    record('  ellipse half-length', e.a, undefined, 'm');
    expect(distance(e.pos, w.units[1]!.pos)).toBeLessThan(e.a * 2);
    expect(e.speed / KNOT).toBeCloseTo(w.units[1]!.speed / KNOT, 1);
  });

  it('warships and ships that switch it off stay silent; switching it on gives the ship away', () => {
    const w = duel([watcher, { type: 'type-052d', side: 'PRC', radar: false, ...at(40, 25) }, { type: 'vlcc', side: 'neutral', radar: false, ais: false, ...at(220, 25) }], { weather: { ...CALM, layer: 0 } });
    w.run(60);
    expect(w.contacts('US').filter((c) => c.methods.includes('AIS'))).toHaveLength(0);
    expect(w.contacts('PRC').filter((c) => c.affiliation === 'hostile')).toHaveLength(0);
    expect(w.issue({ side: 'US', unitId: 'u0', order: { type: 'ais', on: true } }).ok).toBe(true);
    w.run(60);
    const seen = w.contacts('PRC').find((c) => c.methods.includes('AIS'))!;
    expect(seen).toMatchObject({ affiliation: 'hostile', category: 'warship', level: 2 });
    expect(seen.name).toBeUndefined(); expect(seen.typeId).toBeUndefined();
  });

  it('hills block it', () => {
    const near = (terrain: ReturnType<typeof realMap> | { elevation: () => number; highest: number }) => {
      const w = new World({ seed: 1, sheets: SHEETS, terrain, scenario: { ...scenario, units: [
        { id: 'a', side: 'US', name: 'A', type: DDG.id, lat: 26.75, lon: 128.45, course: 0, speedKn: 0, fuelFraction: 1, radar: false },
        { id: 'b', side: 'neutral', name: 'B', type: 'vlcc', lat: 26.6, lon: 127.75, course: 0, speedKn: 0, fuelFraction: 1, radar: false }] } });
      w.run(120); return w.contacts('US').filter((c) => c.methods.includes('AIS')).length;
    };
    const open = near({ elevation: () => -5000, highest: 0 }), island = near(realMap());
    console.log(`  tanker 38 nm away: heard over open sea ${open}, heard across northern Okinawa ${island}`);
    expect(open).toBe(1); expect(island).toBe(0);
  });

  it('sorts the traffic in the starting scenario', () => {
    for (const on of [false, true]) {
      const off: number[] = []; let known = 0, seen = 0;
      const units = scenario.units.map((u) => (u.side === 'neutral' ? { ...u, ais: on } : u));
      for (let seed = 1; seed <= 8; seed++) {
        const w = new World({ seed, scenario: { ...scenario, units }, sheets: SHEETS, terrain: realMap() });
        w.issue({ side: 'US', unitId: 'ddg-115', order: { type: 'route', points: [{ lat: 25.2, lon: 126.6 }, { lat: 24.8, lon: 125.6 }] } });
        w.run(2 * 3600);
        const tracks = (w as unknown as { sensing: { picture(s: string): { tracks: { id: number; truthId: string }[] } } }).sensing.picture('US').tracks;
        for (const c of w.contacts('US')) {
          const u = w.unit(tracks.find((t) => t.id === c.id)!.truthId)!;
          if (u.side !== 'neutral' || c.lost || !c.estimate || distance(u.pos, w.units[0]!.pos) > 40 * NM) continue;
          seen++; if (c.level === 3) known++;
          off.push(nm(distance(c.estimate.pos, u.pos)));
        }
      }
      off.sort((a, b) => a - b);
      console.log(`  starting scenario after 2 h, 8 seeds, merchants ${on ? 'broadcasting' : 'silent'}: ${seen} held within 40 nm, ${known} identified; middle position error ${off[Math.floor(off.length / 2)]!.toFixed(2)} nm`);
      if (on) { expect(seen).toBeGreaterThan(0); expect(known).toBe(seen); }
    }
  });
});
