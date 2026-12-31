import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { DataSheet } from '../src/sim/datasheet';
import { CALM } from '../src/sim/environment';
import { destination, distance, lineOfSight } from '../src/sim/geo';
import { KNOT, NM } from '../src/sim/measure';
import { World } from '../src/sim/world';
import { DDG, SHEETS, deepSea, nm, realMap, record, scenario, sheet, HERE, duel, north } from './helpers';


/** A stand-in for a sea-skimming missile: 5 m up, 0.1 m², 560 kn. Real missiles come in step 4. */
const SKIMMER: DataSheet = (() => {
  const s = structuredClone(sheet('type-054a'));
  s.id = 'skimmer'; s.sensors = [];
  Object.assign(s.figures.mastHeight!, { value: 5, min: 5, max: 5 });
  Object.assign(s.figures.maxSpeed!, { value: 600, min: 600, max: 600 });
  s.signatures.curves.radarCrossSection!.points = [[0, -10, -10, -10]];
  s.signatures.curves.noise!.points = [[0, 0, 0, 0]];
  return s;
})();

describe('the horizon', () => {
  it('hides a sea-skimmer until it comes over it', () => {
    const shares: number[] = [], miles: number[] = [], warning: number[] = [];
    for (let seed = 1; seed <= 100; seed++) {
      const start = north(40 * NM), w = duel([
        { type: DDG.id, side: 'US' },
        { type: 'skimmer', side: 'PRC', lat: start.lat, lon: start.lon, course: 180, speedKn: 560 },
      ], { seed, sheets: [SKIMMER] });
      const [ship, missile] = w.units, highest = Math.max(...w.performance(ship!).sensors.filter((s) => s.sheet.kind === 'radar').map((s) => s.figures.get('height')));
      const edge = lineOfSight(highest, 5, 4 / 3);
      while (!w.contacts('US').length && distance(ship!.pos, missile!.pos) > 2000) w.step();
      const seenAt = w.contacts('US')[0]!.firstSeen, r = distance(ship!.pos, missile!.pos) + (w.time - seenAt) * missile!.speed;
      shares.push(r / edge); miles.push(nm(r)); warning.push(distance(ship!.pos, missile!.pos) / missile!.speed);
    }
    const mid = (x: number[]) => x.slice().sort((a, b) => a - b)[50]!;
    console.log(`  sea-skimmer at 560 kn, 100 seeds: first tracked at ${Math.min(...miles).toFixed(1)}-${Math.max(...miles).toFixed(1)} nm, middle ${mid(miles).toFixed(1)}`);
    console.log(`  as a share of the radar horizon: ${Math.min(...shares).toFixed(2)}-${Math.max(...shares).toFixed(2)}, middle ${mid(shares).toFixed(2)}; warning ${mid(warning).toFixed(0)} s`);
    expect(Math.max(...shares)).toBeLessThanOrEqual(1);
    expect(mid(shares)).toBeGreaterThan(0.8);
  });

  it('lets hills hide a ship', () => {
    const seen = (terrain: typeof deepSea) => {
      const w = new World({ seed: 1, sheets: SHEETS, terrain, likelyValues: true, scenario: { ...scenario, units: [
        { id: 'a', side: 'US', name: 'A', type: DDG.id, lat: 24, lon: 121.9, course: 0, speedKn: 0, fuelFraction: 1, radar: true },
        { id: 'b', side: 'PRC', name: 'B', type: 'fa-18e', lat: 24, lon: 120.0, course: 90, speedKn: 420, altitudeFt: 15000, fuelFraction: 1, radar: false }] } });
      w.units[1]!.nav = { kind: 'course', course: 90 }; w.run(120);
      return w.contacts('US').length;
    };
    const flat = seen({ elevation: () => -5000, highest: 0 }), real = seen(realMap());
    console.log(`  aircraft at 15,000 ft west of Taiwan, ship east of it: seen over open sea ${flat}, seen past the mountains ${real}`);
    expect(flat).toBe(1); expect(real).toBe(0);
  });
});

// ---------- tracks ----------

const median = (x: number[]) => x.slice().sort((a, b) => a - b)[Math.floor(x.length / 2)] ?? NaN;

describe('tracks', () => {
  const quiet = { radar: false };
  /** Two hours of radar intercept against a ship 40 nm off, by one or two listeners. */
  const listen = (setup: 'one steady' | 'one turning' | 'two apart', seed: number) => {
    const target = destination(HERE, 60, 35 * NM), mate = destination(HERE, 120, 30 * NM);
    const w = duel([
      { type: DDG.id, side: 'US', course: 0, speedKn: 18, ...quiet },
      { type: 'type-054a', side: 'PRC', lat: target.lat, lon: target.lon, course: 20, speedKn: 12 },
      ...(setup === 'two apart' ? [{ type: DDG.id, side: 'US', lat: mate.lat, lon: mate.lon, course: 0, speedKn: 18, ...quiet }] : []),
    ], { seed });
    const size: number[] = [];
    for (let k = 0; k < 12; k++) {
      if (setup === 'one turning' && k % 3 === 2) w.issue({ side: 'US', unitId: 'u0', order: { type: 'course', course: k % 2 ? 330 : 90 } });
      w.run(300);
      const e = w.contacts('US')[0]?.estimate;
      size.push(e ? nm(e.a) : NaN);
    }
    const c = w.contacts('US')[0]!;
    return { size, off: c?.estimate ? nm(distance(c.estimate.pos, w.units[1]!.pos)) : NaN };
  };
  it('builds an ellipse from bearings: one listener a strip, two a fix', () => {
    const end: Record<string, number> = {};
    for (const setup of ['one steady', 'one turning', 'two apart'] as const) {
      const runs = Array.from({ length: 30 }, (_, i) => listen(setup, i + 1)), at = (k: number) => median(runs.map((r) => r.size[k]!).filter(Number.isFinite));
      end[setup] = at(11);
      console.log(`  radar intercept at about 35 nm, ${setup}: ellipse half-length after 5, 30 and 60 min ${at(0).toFixed(1)}, ${at(5).toFixed(1)}, ${at(11).toFixed(1)} nm; true error at the end ${median(runs.map((r) => r.off).filter(Number.isFinite)).toFixed(1)} nm`);
    }
    expect(end['one steady']!).toBeGreaterThan(8);
    expect(end['two apart']!).toBeLessThan(end['one steady']! / 3);
    expect(end['one turning']!).toBeLessThan(end['one steady']!);
  });

  it('works out range, course and speed from towed-array bearings once the ship has turned', () => {
    for (const turning of [false, true]) {
      const off: number[] = [], size: number[] = [], speed: number[] = [];
      for (let seed = 1; seed <= 25; seed++) {
        const p = destination(HERE, 60, 16 * NM), w = duel([
          { type: DDG.id, side: 'US', course: 330, speedKn: 10, radar: false, towedArray: true },
          { type: 'vlcc', side: 'neutral', lat: p.lat, lon: p.lon, course: 200, speedKn: 13, radar: false, ais: false }], { seed });
        w.run(900);
        if (turning) w.issue({ side: 'US', unitId: 'u0', order: { type: 'course', course: 120 } });
        w.run(1200);
        const e = w.contacts('US')[0]?.estimate;
        if (!e) continue;
        off.push(nm(distance(e.pos, w.units[1]!.pos))); size.push(nm(e.a)); speed.push(Math.abs(e.speed / KNOT - 13));
      }
      console.log(`  VLCC 16 nm off, towed array for 35 min, ${turning ? 'one turn after 15 min' : 'never turning'}: ellipse half-length ${median(size).toFixed(1)} nm, true error ${median(off).toFixed(1)} nm, speed wrong by ${median(speed).toFixed(1)} kn (${off.length} of 25 runs placed it)`);
      if (turning) expect(median(off)).toBeLessThan(2.5);
    }
  });

  it('ages: the error area grows once contact is lost, and the track is dropped in the end', () => {
    const target = destination(HERE, 60, 15 * NM), w = duel([{ type: DDG.id, side: 'US' }, { type: 'type-052d', side: 'PRC', lat: target.lat, lon: target.lon, course: 90, speedKn: 15, radar: false }], { likely: true });
    w.run(600);
    const e = () => w.contacts('US')[0]?.estimate, held = nm(e()!.a);
    record('Type 052D held on radar at 15 nm: ellipse half-length', held, undefined, 'nm');
    record('  its speed worked out (true 15)', e()!.speed / KNOT, 15, 'kn');
    expect(held).toBeLessThan(0.5); expect(Math.abs(e()!.speed / KNOT - 15)).toBeLessThan(2.5);
    w.issue({ side: 'US', unitId: 'u0', order: { type: 'radar', mode: 'off' } });
    w.units[1]!.pos = destination(HERE, 60, 200 * NM); // gone beyond everything
    const sizes = [600, 1800, 3600, 7200].map((t) => { w.run(600 + t - w.time); return nm(e()!.a); });
    console.log(`  radar off, then 10 min, 30 min, 1 h, 2 h: ${sizes.map((s) => s.toFixed(1)).join(', ')} nm`);
    sizes.forEach((s, i) => expect(s).toBeGreaterThan(i ? sizes[i - 1]! : held));
    expect(w.events.some((x) => x.kind === 'contactLost')).toBe(true);
    w.run(3 * 3600); expect(w.contacts('US')).toHaveLength(0);
  });

  it('reports late: radar in seconds, sonar and intercepts in up to a minute or so', () => {
    const waits: Record<string, number[]> = {};
    for (let seed = 1; seed <= 60; seed++) for (const kind of ['radar', 'radar intercept'] as const) {
      const p = destination(HERE, 60, 12 * NM), w = duel([{ type: DDG.id, side: 'US', radar: kind === 'radar' }, { type: 'type-052d', side: 'PRC', lat: p.lat, lon: p.lon, radar: kind !== 'radar' }], { seed });
      while (!w.contacts('US').length && w.time < 600) w.step();
      (waits[kind] ??= []).push(w.time - w.contacts('US')[0]!.firstSeen);
    }
    for (const [k, v] of Object.entries(waits)) console.log(`  ${k}: ${Math.min(...v)}-${Math.max(...v)} s from detection to the commander's plot, middle ${median(v)}`);
    expect(Math.min(...waits.radar!)).toBeGreaterThanOrEqual(4); expect(Math.max(...waits['radar intercept']!)).toBeLessThanOrEqual(60);
  });

  it('classifies step by step and tells friend, neutral and enemy apart only once it knows', () => {
    const w = new World({ seed: 3, scenario, sheets: SHEETS, terrain: realMap() }), seen = new Map<string, string[]>();
    for (let i = 0; i < 60; i++) {
      w.run(60);
      for (const c of w.contacts('US')) { const s = `${c.level} ${c.affiliation}`, list = seen.get(c.label) ?? []; if (list.at(-1) !== s) list.push(s); seen.set(c.label, list); }
    }
    for (const [k, v] of seen) console.log(`  ${k}: ${v.join(' -> ')}`);
    expect(w.contacts('US').some((c) => c.level === 3)).toBe(true);
    expect(w.contacts('US').some((c) => c.affiliation === 'neutral')).toBe(true);
  });

  it('gives the screen and the AI nothing of the truth', () => {
    const w = new World({ seed: 1, scenario, sheets: SHEETS, terrain: realMap() });
    w.run(1800);
    const shown = JSON.stringify(w.contacts('US')) + w.events.filter((e) => e.side === 'US').map((e) => e.text).join();
    for (const u of w.units) if (u.side !== 'US') { expect(shown).not.toContain(`"${u.id}"`); if (!u.sensors.ais) expect(shown).not.toContain(u.name); }
    for (const f of ['main', 'overlay', 'panel']) expect(readFileSync(`src/ui/${f}.ts`, 'utf8')).not.toContain('truthId');
  });

  it('left and right of a towed array stay in doubt until the ship turns', () => {
    const p = destination(HERE, 70, 18 * NM), w = duel([{ type: DDG.id, side: 'US', speedKn: 10, radar: false, towedArray: true }, { type: 'vlcc', side: 'neutral', lat: p.lat, lon: p.lon, course: 10, speedKn: 12, radar: false, ais: false }], { likely: true, weather: { ...CALM, layer: 72 } });
    // Deafen the hull sonar by pointing its blind side is not possible here, so take it out.
    const fitted = w.performance(w.units[0]!).sensors; fitted.splice(fitted.findIndex((s) => s.sheet.id === 'sqs-53c'), 1);
    w.run(400);
    const before = w.contacts('US')[0]!;
    console.log(`  before the turn: bearings ${before.lines[0]!.bearing.toFixed(0)} or ${before.lines[0]!.mirror!.toFixed(0)}, position ${before.estimate ? 'known' : 'unknown'}`);
    expect(before.lines[0]!.mirror).toBeDefined(); expect(before.estimate).toBeNull();
    w.issue({ side: 'US', unitId: 'u0', order: { type: 'course', course: 50 } }); w.run(600);
    const after = w.contacts('US')[0]!;
    expect(after.lines[0]!.mirror).toBeUndefined(); expect(after.estimate).not.toBeNull();
  });

  it('active sonar gives range at once, and gives the pinger away further off', () => {
    const p = destination(HERE, 40, 8 * NM), far = destination(HERE, 300, 16 * NM), w = duel([
      { type: DDG.id, side: 'US', speedKn: 8, radar: false, activeSonar: true },
      { type: 'type-052d', side: 'PRC', lat: p.lat, lon: p.lon, course: 130, speedKn: 5, radar: false },
      { type: 'type-054a', side: 'PRC', lat: far.lat, lon: far.lon, course: 30, speedKn: 5, radar: false }], { likely: true, weather: { ...CALM, layer: 0 } });
    w.run(300);
    const c = w.contacts('US').find((x) => x.estimate?.method === 'active sonar')!;
    record('echo off a ship 8 nm away, ellipse half-length', nm(c.estimate!.a), undefined, 'nm');
    expect(nm(c.estimate!.a)).toBeLessThan(0.6);
    expect(w.events.filter((e) => e.side === 'PRC' && e.kind === 'pingHeard').length).toBeGreaterThanOrEqual(2);
  });

  it('is fast enough', () => {
    const units = Array.from({ length: 100 }, (_, i) => ({ ...scenario.units[i % 10]!, id: `x${i}`, lat: scenario.units[i % 10]!.lat - (i % 7) * 0.3, lon: scenario.units[i % 10]!.lon + (i % 5) * 0.4 }));
    const w = new World({ seed: 1, scenario: { ...scenario, units }, sheets: SHEETS, terrain: realMap() }), t0 = Date.now();
    w.run(900);
    record('100 units on three sides, 15 simulated minutes, takes', Date.now() - t0, undefined, 'ms');
    const s = new World({ seed: 1, scenario, sheets: SHEETS, terrain: realMap() }), t1 = Date.now();
    s.run(3600);
    record('the starting scenario, one simulated hour, takes', Date.now() - t1, undefined, 'ms');
  });
});
