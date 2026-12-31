import { describe, expect, it } from 'vitest';
import { TimeControl } from '../src/sim/clock';
import { type LatLon, bearing, destination, distance, turnBetween } from '../src/sim/geo';
import { FOOT, KNOT, NM } from '../src/sim/measure';
import type { MissionSpec } from '../src/sim/missions/types';
import type { Order } from '../src/sim/orders';
import { emissionState } from '../src/sim/unit';
import { World } from '../src/sim/world';
import { DDG, FA18, HERE, SHEETS, duel, nm, realMap, record, scenario, sheet } from './helpers';

const send = (w: World, spec: MissionSpec) => w.issue({ side: 'US', plan: { type: 'mission', spec } });
const go = (w: World, spec: MissionSpec) => { const r = send(w, spec); if (!r.ok) throw new Error(r.reason); return w.missions.all.at(-1)!; };
const tell = (w: World, unitId: string, order: Order) => w.issue({ side: 'US', unitId, order });
const full = (w: World, i: number) => w.units[i]!.fuel / w.performance(w.units[i]!).get('fuelCapacity');
const kinds = (w: World, k: string) => w.events.filter((e) => e.kind === k);
const box = (c: LatLon, wide: number, tall: number): LatLon[] => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => destination(destination(c, 90, (x! * wide * NM) / 2), 0, (y! * tall * NM) / 2));
const JET = { type: FA18.id, side: 'US', speedKn: 420, altitudeFt: 25000 }, SHIP = { type: DDG.id, side: 'US' };
const span = (x: number[]) => `${Math.min(...x).toFixed(1)}-${Math.max(...x).toFixed(1)}`;

describe('conditions', () => {
  it('turns back at the fuel level set, and gets home', () => {
    const jets: number[] = [], home: number[] = [], ships: number[] = [];
    for (let seed = 1; seed <= 30; seed++) {
      const w = duel([JET], { seed }), m = go(w, { kind: 'patrol', unitIds: ['u0'], route: [], area: box(destination(HERE, 90, 150 * NM), 60, 40), returnFuel: 0.4 });
      while (!kinds(w, 'missionReturn').length) w.step();
      jets.push(100 * full(w, 0));
      while (m.status === 'running') w.step();
      home.push(100 * full(w, 0)); expect(distance(w.units[0]!.pos, HERE)).toBeLessThan(10 * NM); expect(w.units[0]!.status).toBe('active');
    }
    for (let seed = 1; seed <= 10; seed++) {
      const w = duel([{ ...SHIP, fuelFraction: 0.32 }], { seed }); go(w, { kind: 'patrol', unitIds: ['u0'], route: [], area: box(HERE, 60, 40), speed: 28 * KNOT, returnFuel: 0.3 });
      while (!kinds(w, 'missionReturn').length) w.step();
      ships.push(100 * full(w, 0));
    }
    console.log(`  return at 40%: 30 F/A-18Es turned back at ${span(jets)}%, reached the return point with ${span(home)}%; at 30%: 10 destroyers turned at ${span(ships)}%`);
    for (const x of jets) expect(Math.abs(x - 40)).toBeLessThan(0.3);
    for (const x of ships) expect(Math.abs(x - 30)).toBeLessThan(0.3);
  });

  it('says beforehand when the fuel level set is too low to get home', () => {
    let dry = 0, warnedDry = 0, safe = 0, warnedSafe = 0;
    for (let seed = 1; seed <= 12; seed++) for (const returnFuel of [0.15, 0.25, 0.45]) {
      const w = duel([JET], { seed }), spec: MissionSpec = { kind: 'patrol', unitIds: ['u0'], route: [], area: box(destination(HERE, 90, 350 * NM), 60, 40), returnFuel };
      const warned = w.planMission('US', spec).problems.some((p) => p.text.includes('too late')), m = go(w, spec);
      while (m.status === 'running') w.step();
      if (w.units[0]!.fuel <= 0) { dry++; if (warned) warnedDry++; } else if (full(w, 0) > 0.05) { safe++; if (warned) warnedSafe++; }
    }
    console.log(`  patrol 350 nm out, return at 15, 25 or 45%: ${dry} ran dry on the way back, ${warnedDry} warned of beforehand; ${safe} got back with over 5%, ${warnedSafe} warned of`);
    expect(dry).toBeGreaterThan(10); expect(warnedDry).toBe(dry); expect(warnedSafe).toBe(0);
  });

  it('retreats when damaged, and hands the lead on', () => {
    const w = duel([SHIP, { ...SHIP, lat: 20.96 }]), m = go(w, { kind: 'transit', unitIds: ['u0', 'u1'], route: [destination(HERE, 90, 60 * NM)], returnDamage: 0.3 });
    w.run(3600); w.units[0]!.damage = 0.2; w.run(60); expect(kinds(w, 'missionReturn')).toHaveLength(0);
    w.units[0]!.damage = 0.35; w.run(60);
    expect(m.members.map((x) => x.state)).toEqual(['returning', 'on']); expect(w.units[1]!.nav.kind).toBe('route');
    while (m.status === 'running') w.step();
    expect(distance(w.units[0]!.pos, HERE)).toBeLessThan(500); expect(distance(w.units[1]!.pos, destination(HERE, 90, 60 * NM))).toBeLessThan(500);
  });

  it('starts and finishes at the times set', () => {
    const w = duel([JET]), m = go(w, { kind: 'patrol', unitIds: ['u0'], route: [], area: box(HERE, 60, 40), start: { clock: 600 }, finish: { clock: 4200 } });
    w.run(599); expect(m.status).toBe('waiting'); w.run(3000); expect(m.status).toBe('running'); w.run(700); expect(m.status).toBe('complete');
    expect(m.startedAt).toBe(600); expect(m.endedAt).toBe(4200);
  });
});

describe('missions', () => {
  it('patrols: stays inside the area and keeps going round', () => {
    const area = box(HERE, 60, 30), w = duel([JET, SHIP]); go(w, { kind: 'patrol', unitIds: ['u0'], route: [], area }); go(w, { kind: 'patrol', unitIds: ['u1'], route: [], area });
    w.run(1800); let out = 0, n = 0;
    for (; n < 600; n++) { w.run(10); for (const u of w.units) if (Math.abs(turnFrom(u.pos, 90)) > 32 * NM || Math.abs(turnFrom(u.pos, 0)) > 17 * NM) out++; }
    record('patrol of 60 x 30 nm, time outside it by over 2 nm', (100 * out) / (2 * n), undefined, '%');
    expect(out / n).toBeLessThan(0.02); expect(kinds(w, 'unitIdle')).toHaveLength(0);
  });

  it('searches: passes within half a lane of everywhere', () => {
    for (const [name, unit, spacing, wide, tall] of [['F/A-18E, 40 nm lanes', JET, 40, 200, 160], ['destroyer, 15 nm lanes', SHIP, 15, 60, 45]] as const) {
      const w = duel([unit]), area = box(HERE, wide, tall), m = go(w, { kind: 'search', unitIds: ['u0'], route: [], area, laneSpacing: spacing * NM }), way: LatLon[] = [];
      while (m.status === 'running' && w.time < 40 * 3600) { w.run(30); way.push({ ...w.units[0]!.pos }); }
      let seen = 0, n = 0;
      for (let x = -0.475; x < 0.5; x += 0.05) for (let y = -0.475; y < 0.5; y += 0.05) { n++; const p = destination(destination(HERE, 90, x * wide * NM), 0, y * tall * NM); if (way.some((q) => distance(p, q) < 0.56 * spacing * NM)) seen++; }
      console.log(`  search of ${wide} x ${tall} nm by ${name}: ${((100 * seen) / n).toFixed(0)}% covered in ${(w.time / 3600).toFixed(1)} h`);
      expect(seen / n).toBeGreaterThan(0.95); expect(m.status).toBe('complete'); expect(kinds(w, 'unitIdle')).toHaveLength(1);
    }
  });

  it('escorts: keeps station through turns and speed changes', () => {
    for (const [name, unit, ring] of [['destroyer', SHIP, 2.5], ['F/A-18E', JET, 10]] as const) {
      const w = duel([{ ...SHIP, speedKn: 15 }, { ...unit, lat: 20.9 }]); go(w, { kind: 'escort', unitIds: ['u1'], route: [], escortId: 'u0' });
      const off: number[] = [];
      for (let k = 0; k < 6; k++) { tell(w, 'u0', { type: 'course', course: k * 70 }); tell(w, 'u0', { type: 'speed', speed: (12 + 3 * (k % 4)) * KNOT }); for (let j = 0; j < 30; j++) { w.run(30); if (w.time > 1200) off.push(nm(distance(w.units[0]!.pos, w.units[1]!.pos))); } }
      console.log(`  ${name} escorting a destroyer that turns every 15 min: ${span(off)} nm away, ${ring} wanted`);
      expect(Math.max(...off)).toBeLessThan(ring * 1.6); expect(Math.min(...off)).toBeGreaterThan(ring * 0.4);
    }
  });

  it('flies as a formation', () => {
    const w = duel([JET, { ...JET, lat: 20.95 }], { likely: true }); go(w, { kind: 'transit', unitIds: ['u0', 'u1'], route: [destination(HERE, 90, 120 * NM), destination(HERE, 60, 200 * NM), destination(HERE, 45, 320 * NM)] });
    w.run(300); const off: number[] = [], high: number[] = [];
    while (kinds(w, 'missionComplete').length === 0) { w.run(10); off.push(nm(distance(w.units[0]!.pos, w.units[1]!.pos))); high.push(Math.abs(w.units[0]!.altitude - w.units[1]!.altitude) / FOOT); }
    console.log(`  two F/A-18Es over 320 nm: ${span(off)} nm apart, 1 wanted; heights within ${Math.max(...high).toFixed(0)} ft`);
    expect(Math.max(...off)).toBeLessThan(2.5);
  });

  it('strikes: reaches the target on time, fires nothing, comes back', () => {
    const target = destination(HERE, 45, 180 * NM), w = duel([JET, { ...JET, lat: 20.98 }]);
    const m = go(w, { kind: 'strike', unitIds: ['u0', 'u1'], route: [{ ...destination(HERE, 60, 90 * NM), altitude: 5000 * FOOT }], target: { pos: target, time: { clock: 1800 } }, altitude: 25000 * FOOT, thenReturn: true });
    while (m.status === 'running') w.step();
    record('time over target, off by', m.arrivals[0]!.actual - 1800, undefined, 's');
    expect(Math.abs(m.arrivals[0]!.actual - 1800)).toBeLessThan(15); expect(kinds(w, 'overTarget')).toHaveLength(1); expect(distance(w.units[0]!.pos, HERE)).toBeLessThan(10 * NM);
  });

  it('strikes a moving contact where the plot says it is', () => {
    const p = destination(HERE, 45, 90 * NM), w = duel([{ ...JET, course: 45 }, { type: 'type-052d', side: 'PRC', lat: p.lat, lon: p.lon, course: 135, speedKn: 25, radar: false }], { likely: true });
    w.units[1]!.nav = { kind: 'course', course: 135 }; tell(w, 'u0', { type: 'course', course: 45 });
    while (!w.contacts('US')[0]?.estimate) w.step();
    const c = w.contacts('US')[0]!, m = go(w, { kind: 'strike', unitIds: ['u0'], route: [], target: { pos: c.estimate!.pos, trackId: c.id } }); let miss = 0;
    while (m.status === 'running') { w.step(); if (kinds(w, 'overTarget').length && !miss) miss = nm(distance(w.units[0]!.pos, w.units[1]!.pos)); }
    record('passes over a ship doing 25 kn, off by', miss, undefined, 'nm'); expect(miss).toBeLessThan(2);
  });
});
const turnFrom = (p: LatLon, axis: number) => distance(HERE, p) * Math.cos((turnBetween(axis, bearing(HERE, p)) * Math.PI) / 180);

describe('the player in command', () => {
  it('lets right-click steering override the leg, and gives the unit back', () => {
    const w = duel([JET]), far = destination(HERE, 90, 200 * NM), m = go(w, { kind: 'transit', unitIds: ['u0'], route: [{ ...far, time: { clock: 3000 } }] });
    w.run(300); expect(tell(w, 'u0', { type: 'steer', toward: destination(HERE, 0, 100 * NM) }).ok).toBe(true);
    w.run(300); expect(m.members[0]!.state).toBe('steered'); expect(m.status).toBe('running'); expect(Math.abs(turnBetween(w.units[0]!.course, bearing(w.units[0]!.pos, destination(HERE, 0, 100 * NM))))).toBeLessThan(20);
    expect(w.issue({ side: 'US', plan: { type: 'resume', unitId: 'u0' } }).ok).toBe(true);
    while (m.status === 'running') w.step();
    record('steered away for 5 min, then given back: arrives off by', m.arrivals[0]!.actual - 3000, undefined, 's'); expect(Math.abs(m.arrivals[0]!.actual - 3000)).toBeLessThan(15);
    // Steered away for good: the alert says when the time is lost.
    const v = duel([JET]); go(v, { kind: 'transit', unitIds: ['u0'], route: [{ ...far, time: { clock: 1700 } }] }); v.run(60); tell(v, 'u0', { type: 'course', course: 270 }); v.run(1600);
    expect(kinds(v, 'timeMissed')).toHaveLength(1);
  });

  it('does nothing nobody ordered', () => {
    const w = new World({ seed: 3, scenario, sheets: SHEETS, terrain: realMap() }), at = w.units.filter((u) => u.side === 'US').map((u) => ({ u, nav: JSON.stringify(u.nav), pos: { ...u.pos }, sensors: JSON.stringify(u.sensors), standing: JSON.stringify(u.standing) }));
    w.run(2400);
    for (const x of at) { expect(JSON.stringify(x.u.nav)).toBe(x.nav); expect(JSON.stringify(x.u.sensors)).toBe(x.sensors); expect(JSON.stringify(x.u.standing)).toBe(x.standing); if (x.u.domain === 'surface') expect(distance(x.u.pos, x.pos)).toBeLessThan(0.01); }
    expect(w.missions.all).toHaveLength(0);
  });

  it('refuses plans it cannot start, and other people’s units', () => {
    const w = duel([JET, SHIP, { ...JET, side: 'PRC' }]), route = [destination(HERE, 90, 50 * NM)];
    const no = (s: Partial<MissionSpec>) => { const r = send(w, { kind: 'transit', unitIds: ['u0'], route, ...s }); return r.ok ? 'accepted' : r.reason; };
    for (const s of [{ unitIds: [] }, { unitIds: ['u2'] }, { unitIds: ['u0', 'u1'] }, { route: [] }, { kind: 'patrol' }, { kind: 'strike' }, { kind: 'escort' }, { start: { h: 0 } }, { speed: NaN }] as Partial<MissionSpec>[]) expect(no(s)).not.toBe('accepted');
    expect(w.commands).toHaveLength(0); expect(w.issue({ side: 'US', plan: { type: 'group', name: 'x', unitIds: ['u0', 'u2'] } }).ok).toBe(false);
  });
});

describe('alerts', () => {
  it('slows time for what needs the player and only lists the rest', () => {
    const w = duel([JET]), t = new TimeControl(w, 'US'), slowed: string[] = []; t.paused = false;
    go(w, { kind: 'transit', unitIds: ['u0'], route: [{ ...destination(HERE, 90, 40 * NM), time: { clock: 60 } }, destination(HERE, 60, 80 * NM)] });
    for (let i = 0; i < 60; i++) { t.rate = 60; const n = w.events.length; t.advance(0.5); if (t.rate === 1) slowed.push(w.events.slice(n).filter((e) => e.level === 'alert' || e.level === 'critical').map((e) => e.kind).join()); }
    console.log(`  a whole transit slowed time for: ${slowed.join(', ')}; listed without slowing: ${w.events.filter((e) => e.level === 'notice').map((e) => e.kind).join(', ')}`);
    expect(slowed).toEqual(['timeMissed', 'unitIdle']); expect(kinds(w, 'missionComplete')[0]!.level).toBe('notice');
  });
});

describe('emissions', () => {
  it('starts ships on navigation radar with the array out, and changes them by named state', () => {
    const w = new World({ seed: 1, scenario, sheets: SHEETS, terrain: realMap() });
    for (const u of w.units.filter((x) => x.side === 'US')) expect(emissionState(u, w.performance(u))).toBe({ air: 'radars', surface: 'navigation', subsurface: 'silent', land: 'silent' }[u.domain]);
    expect(w.units[0]!.sensors.array).toBe('out');
    tell(w, 'ddg-115', { type: 'towedArray', out: false }); expect(w.units[0]!.sensors.array).toBe('stowed');
    tell(w, 'ddg-115', { type: 'towedArray', out: true }); expect(w.units[0]!.sensors.array).toBe('out');
    for (const state of ['silent', 'full', 'navigation'] as const) { tell(w, 'ddg-115', { type: 'emissions', state }); expect(emissionState(w.units[0]!, w.performance(w.units[0]!))).toBe(state); }
    expect(tell(w, 'mace-201', { type: 'emissions', state: 'navigation' }).ok).toBe(false);
  });

  it('hides a destroyer that uses only its navigation radar', () => {
    const heard = (emissions: 'silent' | 'navigation' | 'radars', d: number) => { let n = 0, named = 0; for (let seed = 1; seed <= 20; seed++) { const p = destination(HERE, 0, d * NM), w = duel([{ ...SHIP, emissions }, { type: 'j-16', side: 'PRC', lat: p.lat, lon: p.lon, altitudeFt: 30000, speedKn: 420, radar: false }], { seed }); w.run(180); const c = w.contacts('PRC')[0]; if (c) n++; if (c && c.level === 3) named++; } return [n * 5, named * 5]; };
    for (const s of ['silent', 'navigation', 'radars'] as const) { const r = [30, 80, 150, 200].map((d) => heard(s, d)); console.log(`  J-16 at 30,000 ft listening 3 min for a destroyer, ${s}: heard ${r.map((x) => x[0]).join(', ')}% at 30, 80, 150, 200 nm; type known ${r.map((x) => x[1]).join(', ')}%`); if (s === 'silent') expect(r[0]![0]).toBe(0); if (s === 'navigation') expect(r[0]![1]).toBe(0); if (s === 'radars') expect(r[1]![1]).toBeGreaterThan(80); }
    expect(sheet('ddg-51-flight-iia').sensors.filter((x) => x.navigation)).toHaveLength(1);
  });
});

describe('repeatable missions', () => {
  it('gives the same result for the same seed, at any speed, and from the command log', () => {
    const start = (seed: number) => new World({ seed, scenario, sheets: SHEETS, terrain: realMap() });
    const play = (seed: number, rate: number) => {
      const w = start(seed), t = new TimeControl(w, 'US'), until = (s: number) => { t.paused = false; while (w.tick < s) { t.rate = Math.min(rate, s - w.tick); t.advance(1); } };
      const sea = { lat: 25.4, lon: 125.6 };
      w.issue({ side: 'US', plan: { type: 'group', name: 'Mace flight', unitIds: ['mace-201', 'mace-202'] } }); w.issue({ side: 'US', plan: { type: 'hHour', at: 5400 } });
      go(w, { kind: 'patrol', unitIds: ['mace-201', 'mace-202'], route: [], area: box(sea, 60, 40), onStation: { h: -1800 }, returnFuel: 0.4 });
      go(w, { kind: 'transit', unitIds: ['ddg-115', 'ddg-105'], route: [{ lat: 25.7, lon: 127 }, { lat: 25.4, lon: 126.6, time: { h: 1800 } }] });
      until(2000); tell(w, 'mace-202', { type: 'steer', toward: { lat: 25, lon: 125 } }); until(2600); w.issue({ side: 'US', plan: { type: 'resume', unitId: 'mace-202' } });
      w.issue({ side: 'US', plan: { type: 'hHour', at: 6000 } }); until(10800); return w;
    };
    const a = play(5, 3600), b = start(5);
    expect(play(5, 60).snapshot()).toBe(a.snapshot()); expect(play(6, 3600).snapshot()).not.toBe(a.snapshot());
    for (const c of a.commands) { b.run(c.tick - b.tick); b.issue(c); } b.run(a.tick - b.tick);
    expect(b.snapshot()).toBe(a.snapshot());
    console.log(`  3 h with two missions, a group, an override and a moved H-hour: identical at 60x, 3600x and from the ${a.commands.length} logged commands`);
  });
});
