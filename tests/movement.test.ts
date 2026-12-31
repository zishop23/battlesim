import { describe, expect, it } from 'vitest';
import { distance, turnBetween } from '../src/sim/geo';
import { FOOT, KNOT, NM, POUND } from '../src/sim/measure';
import { cruiseBurn, speedLimits } from '../src/sim/movement/air';
import { DDG, FA18, deepSea, lone, nm, realMap, record, scenario } from './helpers';
import { World } from '../src/sim/world';

const until = (w: World, done: () => boolean, max = 1e6) => { while (!done()) { if (w.tick > max) throw new Error('never happened'); w.step(); } return w.time; };

describe('ship', () => {
  it('stays put without orders', () => {
    const { world, u } = lone({});
    const before = { ...u.pos };
    world.run(86400);
    expect(u.pos).toEqual(before);
    expect(u.course).toBe(90);
  });

  it('crosses from Okinawa to Taiwan at 20 kn in the expected time on the real map', () => {
    const { world, u, order } = lone({ lat: 25.9, lon: 127.3, course: 270 }, { terrain: realMap() });
    const goal = { lat: 24.6, lon: 122.3 };
    const expected = distance(u.pos, goal) / (20 * KNOT);
    order({ type: 'route', points: [goal] });
    const t = until(world, () => world.events.some((e) => e.kind === 'orderComplete'));
    record('Okinawa-Taiwan distance', nm(distance({ lat: 25.9, lon: 127.3 }, goal)), undefined, 'nm');
    record('DDG crossing at 20 kn', t / 3600, expected / 3600, 'h');
    expect(t / expected).toBeCloseTo(1, 1);
    expect(Math.abs(t - expected)).toBeLessThan(600);
    world.run(300);
    record('stops this far from the point', distance(u.pos, goal), undefined, 'm');
    expect(u.speed).toBe(0);
    expect(distance(u.pos, goal)).toBeLessThan(120);
    expect(world.events.filter((e) => e.kind === 'orderComplete')).toHaveLength(1);
  });

  it('turns, speeds up and slows like a destroyer', () => {
    const { world, u, order } = lone({});
    order({ type: 'speed', speed: 30 * KNOT });
    const t = until(world, () => u.speed >= 29.5 * KNOT);
    record('DDG 0 to 30 kn', t, undefined, 's');
    expect(t).toBeGreaterThan(60); expect(t).toBeLessThan(300);
    order({ type: 'course', course: 270 });
    const start = { ...u.pos }, t0 = world.time;
    let slowest = 99;
    until(world, () => { slowest = Math.min(slowest, u.speed / KNOT); return Math.abs(turnBetween(u.course, 270)) < 0.1; });
    record('DDG 180° turn at 30 kn', world.time - t0, undefined, 's');
    record('DDG tactical diameter', distance(start, u.pos), 700, 'm');
    record('DDG slowest speed in the turn', slowest, 30 * 0.85, 'kn');
    expect(distance(start, u.pos) / 700).toBeCloseTo(1, 1);
    const t1 = world.time;
    order({ type: 'stop' });
    until(world, () => u.speed === 0);
    record('DDG 30 kn to stop', world.time - t1, undefined, 's');
  });

  it('burns fuel as its data sheet says and has the published range', () => {
    const { world, u, order } = lone({ speedKn: 20 });
    order({ type: 'course', course: 90 });
    world.run(24 * 3600);
    const used = 1250e3 - u.fuel;
    record('DDG fuel for 24 h at 20 kn', used / 1000, 24 * 5.65, 't');
    expect(used / (24 * 5650)).toBeCloseTo(1, 3);
    record('DDG range at 20 kn', nm((u.fuel + used) / u.fuelFlow * u.speed), 4400, 'nm');
    order({ type: 'speed', speed: 30 * KNOT });
    world.run(600);
    record('DDG range at 30 kn', nm(1250e3 / u.fuelFlow * u.speed), undefined, 'nm');
  });

  it('warns about a route over land and stops before going aground', () => {
    const { world, u, order } = lone({ lat: 24.2, lon: 122.6, course: 270 }, { terrain: realMap() });
    order({ type: 'route', points: [{ lat: 24.0, lon: 120.0 }] });
    expect(world.events.some((e) => e.kind === 'shoalAhead')).toBe(true);
    until(world, () => world.events.some((e) => e.kind === 'shoalStop'));
    until(world, () => u.speed === 0);
    const depth = -realMap().elevation(u.pos)!;
    record('depth where the DDG stopped off Hualien', depth, undefined, 'm');
    expect(depth).toBeGreaterThan(9.4);
    order({ type: 'course', course: 90 });
    world.run(1800);
    record('speed after turning back out to sea', u.speed / KNOT, undefined, 'kn');
    expect(u.speed).toBeGreaterThan(9);
  });

  it('rounds a many-legged route, even with points inside its turning circle', () => {
    const { world, order } = lone({ speedKn: 20 });
    order({ type: 'route', points: [{ lat: 20, lon: 128.1 }, { lat: 20.1, lon: 128.1 }, { lat: 20.1, lon: 128.102 }, { lat: 20.099, lon: 128.1 }, { lat: 20, lon: 128 }] });
    until(world, () => world.events.some((e) => e.kind === 'orderComplete'), 7200);
  });

  it('runs dry, warns first, then stops', () => {
    const { world, u, order } = lone({ speedKn: 20, fuelFraction: 0.31 });
    order({ type: 'course', course: 90 });
    until(world, () => u.fuel === 0);
    world.run(300);
    expect(world.events.filter((e) => e.kind !== 'order').map((e) => e.kind)).toEqual(['fuelLow', 'fuelOut']);
    expect(u.speed).toBe(0);
  });
});

const jet = { type: FA18.id, speedKn: 490, altitudeFt: 35000 };
describe('aircraft', () => {
  it('has a believable performance envelope', () => {
    const { world, u } = lone(jet);
    const perf = world.performance(u);
    for (const [ft, kn] of [[0, 350], [0, 480], [35000, 490]] as const) {
      record(`F/A-18E burn at ${ft} ft, ${kn} kn, full fuel`, cruiseBurn(u, perf, ft * FOOT, kn * KNOT) * 3600 / POUND, undefined, 'lb/h');
    }
    record('F/A-18E slowest safe speed at sea level', speedLimits(u, perf, 0).min / KNOT, undefined, 'kn');
    record('F/A-18E top speed at 36,000 ft', speedLimits(u, perf, 36000 * FOOT).max / KNOT, undefined, 'kn');
    expect(cruiseBurn(u, perf, 0, 480 * KNOT)).toBeGreaterThan(1.7 * cruiseBurn(u, perf, 35000 * FOOT, 480 * KNOT));
  });

  it('flies about the published range from sea level with a 10% reserve', () => {
    const { world, u, order } = lone({ ...jet, speedKn: 350, altitudeFt: 500 });
    order({ type: 'course', course: 90 });
    order({ type: 'altitude', altitude: 36000 * FOOT });
    const tTop = until(world, () => u.altitude > 35900 * FOOT);
    record('F/A-18E climb from 500 to 36,000 ft', tTop / 60, undefined, 'min');
    order({ type: 'speed', speed: 490 * KNOT });
    let d = 0;
    until(world, () => { d += u.speed; return u.fuel < 0.1 * 14400 * POUND; });
    record('F/A-18E range, internal fuel', nm(d), 1267, 'nm');
    expect(nm(d) / 1267).toBeGreaterThan(0.92); expect(nm(d) / 1267).toBeLessThan(1.08);
  });

  it('reaches a destination on time, then circles it', () => {
    const { world, u, order } = lone(jet);
    const goal = { lat: 23, lon: 131 }, expected = distance(u.pos, goal) / (490 * KNOT);
    order({ type: 'route', points: [goal] });
    const t = until(world, () => world.events.some((e) => e.kind === 'orderComplete'));
    record(`F/A-18E ${Math.round(nm(distance({ lat: 20, lon: 128 }, goal)))} nm leg at 490 kn`, t / 60, expected / 60, 'min');
    expect(t / expected).toBeCloseTo(1, 1);
    let far = 0;
    for (let i = 0; i < 1800; i++) { world.step(); far = Math.max(far, distance(u.pos, goal)); }
    record('widest point of its circle', nm(far), undefined, 'nm');
    expect(far).toBeLessThan(15 * NM);
  });

  it('turns at the rate its bank allows', () => {
    const { world, u, order } = lone(jet);
    order({ type: 'course', course: 270 });
    const t = until(world, () => Math.abs(turnBetween(u.course, 270)) < 0.1);
    const want = Math.PI / ((9.80665 * Math.sqrt(3)) / (490 * KNOT));
    record('F/A-18E 180° turn at 490 kn, 2 g', t, want, 's');
    expect(t / want).toBeLessThan(1.3);
  });

  it('uses the afterburner for supersonic speed, at a price', () => {
    const { world, u, order } = lone(jet);
    order({ type: 'course', course: 90 });
    world.run(60);
    const cruise = u.fuelFlow;
    order({ type: 'speed', speed: 900 * KNOT });
    until(world, () => u.speed > 850 * KNOT, 3000);
    record('F/A-18E 490 to 850 kn', world.time - 60, undefined, 's');
    world.run(300);
    record('F/A-18E speed settled at, ordered 900', u.speed / KNOT, undefined, 'kn');
    record('burn at that speed over cruise burn', u.fuelFlow / cruise, undefined, 'times');
    expect(u.fuelFlow / cruise).toBeGreaterThan(4);
  });

  it('climbs over Taiwan’s mountains when ordered to stay low', () => {
    const { world, u, order } = lone({ ...jet, lat: 23.5, lon: 119.8, speedKn: 350, altitudeFt: 1000 }, { terrain: realMap() });
    order({ type: 'course', course: 90 });
    let least = Infinity, top = 0;
    for (let i = 0; i < 1200; i++) {
      world.step();
      const g = realMap().elevation(u.pos)!;
      if (g > 0) { least = Math.min(least, u.altitude - g); top = Math.max(top, g); }
    }
    record('highest ground crossed', top, undefined, 'm');
    record('least height above ground', least, undefined, 'm');
    expect(u.status).toBe('active'); expect(least).toBeGreaterThan(80);
    expect(u.altitude).toBeLessThan(400);
  });

  it('warns, runs dry, glides and is lost', () => {
    const { world, u, order } = lone({ ...jet, fuelFraction: 0.32 });
    order({ type: 'course', course: 90 });
    const low = until(world, () => u.fuelLowWarned), dry = until(world, () => u.fuel === 0);
    const down = until(world, () => u.status === 'lost');
    record('F/A-18E fuel warning to empty at 35,000 ft', (dry - low) / 60, undefined, 'min');
    record('glide', (down - dry) / 60, undefined, 'min');
    expect(order({ type: 'course', course: 1 }).ok).toBe(false);
  });
});

describe('many seeded runs', () => {
  it('spreads performance within the data sheet ranges', () => {
    const ranges: number[] = [], jets: number[] = [];
    for (let seed = 1; seed <= 200; seed++) {
      const w = new World({ seed, scenario, sheets: [DDG, FA18], terrain: deepSea });
      const [ship, jetU] = [w.units[0]!, w.units[1]!];
      const p = w.performance(ship);
      ranges.push(nm(p.get('fuelCapacity') / p.at('fuelBurn', 20 * KNOT) * 20 * KNOT));
      const q = w.performance(jetU);
      jets.push(490 * q.get('fuelCapacity') / cruiseBurn({ ...jetU, fuel: jetU.fuel / 2 }, q, 35000 * FOOT, 490 * KNOT) / 3600);
    }
    for (const [name, r] of [['DDG range at 20 kn', ranges], ['F/A-18E still-air cruise range', jets]] as const) {
      r.sort((a, b) => a - b);
      console.log(`  ${name} over 200 seeds: 5% ${r[10]!.toFixed(0)}, middle ${r[100]!.toFixed(0)}, 95% ${r[190]!.toFixed(0)} nm`);
    }
    expect(ranges[0]).toBeGreaterThan(1150 / 6.4 * 20 * 0.99); expect(ranges[199]).toBeLessThan(1450 / 5 * 20 * 1.01);
  });
});
