import { type Air, atmosphere } from '../atmosphere';
import type { Performance } from '../datasheet';
import { destination, turnBetween, wrap360 } from '../geo';
import { FOOT, G, clamp } from '../measure';
import type { Terrain } from '../terrain';
import type { Unit } from '../unit';
import type { MoveContext } from './index';
import { guide } from './navigation';

const HOLD_LOAD = 1.15;           // a gentle 30-degree bank
const TERRAIN_CLEARANCE = 500 * FOOT;
export const MIN_ALTITUDE = 100 * FOOT;

const mass = (u: Unit, perf: Performance): number => perf.get('zeroFuelMass') + u.fuel + (u.arms?.mass ?? 0);

/** Lift, drag and thrust for a true airspeed and load factor. */
function forces(unit: Unit, perf: Performance, air: Air, m: number, v: number, load: number) {
  const mach = v / air.soundSpeed, S = perf.get('wingArea');
  const q = 0.5 * air.density * v * v;
  const cl = (load * m * G) / (q * S);
  const cd = perf.get('zeroLiftDrag') * perf.at('waveDrag', mach) + perf.get('inducedDrag') * cl * cl;
  const lapse = air.sigma ** 0.75 * (1 + 0.15 * mach); // thinner air, less thrust; ram pressure gives a little back
  return {
    drag: q * (S * cd + (unit.arms?.drag ?? 0)),
    dry: perf.get('thrustDry') * lapse,
    wet: perf.get('thrustAfterburner') * air.sigma ** 0.75 * (1 + 0.35 * mach),
    maxLoad: (q * S * perf.get('maxLift')) / (m * G),
    mach,
  };
}

/** Kilograms per second for a thrust, using the afterburner above full dry thrust. */
function fuelFlow(perf: Performance, air: Air, mach: number, thrust: number, dry: number, wet: number): number {
  const hot = Math.sqrt(air.theta);
  const cDry = perf.get('sfcDry') * (1 + 0.35 * mach) * hot;
  if (thrust <= dry) return Math.max(perf.get('idleFuelFlow'), thrust * cDry);
  const full = wet * perf.get('sfcAfterburner') * hot;
  return dry * cDry + (full - dry * cDry) * Math.min(1, (thrust - dry) / (wet - dry));
}

/** Slowest and fastest safe true airspeed at an altitude, for the panel and for limiting orders. */
export function speedLimits(u: Unit, perf: Performance, altitude = u.altitude): { min: number; max: number } {
  const air = atmosphere(altitude);
  const stall = Math.sqrt((2 * mass(u, perf) * G) / (air.density * perf.get('wingArea') * perf.get('maxLift')));
  return { min: 1.2 * stall, max: perf.at('maxMach', altitude) * air.soundSpeed * (u.arms?.disabled.includes('propulsion:1') ? 0.65 : 1) };
}

/** Fuel flow in steady level flight, in kg/s; the panel uses it for endurance. */
export function cruiseBurn(u: Unit, perf: Performance, altitude: number, speed: number): number {
  const air = atmosphere(altitude), f = forces(u, perf, air, mass(u, perf), speed, 1);
  return fuelFlow(perf, air, f.mach, f.drag, f.dry, f.wet);
}

function groundAhead(terrain: Terrain, u: Unit): number {
  let top = 0;
  for (let d = 0; d <= 25000; d += 900) top = Math.max(top, terrain.elevation(destination(u.pos, u.course, d)) ?? 0);
  return top;
}

export function moveAir(u: Unit, perf: Performance, { dt, terrain, emit }: MoveContext): void {
  const air = atmosphere(u.altitude), m = mass(u, perf);
  const { min, max } = speedLimits(u, perf);
  const vWanted = clamp(u.orderedSpeed, min, Math.max(min, max));

  // Turn: bank gives a load factor, limited by what the wing can lift at this speed and height.
  const available = Math.max(1.02, forces(u, perf, air, m, u.speed, 1).maxLoad * 0.85);
  const load = Math.min(u.nav.kind === 'hold' ? HOLD_LOAD : perf.get('turnLoad'), available);
  const rate = (G * Math.sqrt(load * load - 1)) / u.speed; // rad/s
  const g = guide(u, u.speed / rate, Math.max(150, 0.6 * u.speed * dt));
  if (g.arrived) {
    u.nav = { kind: 'hold' };
    emit('orderComplete', u, `${u.name} has reached its destination and is circling.`);
  }
  const maxTurn = ((rate * 180) / Math.PI) * dt;
  const turn = u.nav.kind === 'hold' ? maxTurn : clamp(turnBetween(u.course, g.course), -maxTurn, maxTurn);
  const usedLoad = 1 + (load - 1) * Math.abs(turn / maxTurn);
  u.course = wrap360(u.course + turn);

  const f = forces(u, perf, air, m, u.speed, usedLoad);
  const safe = terrain.highest + TERRAIN_CLEARANCE;
  const ground = Math.min(u.altitude, u.orderedAltitude) > safe ? 0 : groundAhead(terrain, u);
  const floor = ground > 0 ? ground + TERRAIN_CLEARANCE : MIN_ALTITUDE;
  const goal = clamp(Math.max(u.orderedAltitude, floor), MIN_ALTITUDE, perf.get('ceiling'));
  let vs: number, accel: number;

  if (u.fuel <= 0) {
    // Engines out: trade height for speed at about best glide.
    vs = -clamp((f.drag * u.speed) / (m * G), 5, 80);
    accel = clamp((1.35 * min - u.speed) / 5, -2, 2);
    u.fuelFlow = 0;
  } else {
    // Dry thrust, unless the ordered speed cannot be held without the afterburner.
    const needed = forces(u, perf, air, m, vWanted, usedLoad).drag;
    const thrustMax = needed > f.dry * 0.97 || u.speed < min ? f.wet : f.dry;
    const specificPower = ((thrustMax - f.drag) * u.speed) / (m * G); // climb rate with everything put into climbing
    const vsWanted = clamp((goal - u.altitude) / 8, -perf.get('descentRateMax'), perf.get('climbRateMax'));
    const share = u.speed < vWanted - 2 ? 0.6 : 1; // slow: keep some thrust for speed
    vs = vsWanted > 0 ? Math.min(vsWanted, Math.max(0, specificPower * share)) : vsWanted;
    const climbForce = (m * G * vs) / u.speed;
    const most = (thrustMax - f.drag - climbForce) / m, least = (-f.drag * 1.5 - climbForce) / m; // speed brake
    accel = clamp((vWanted - u.speed) / dt, Math.min(least, most), most);
    const thrust = Math.max(0, f.drag + climbForce + m * accel);
    u.fuelFlow = fuelFlow(perf, air, f.mach, thrust, f.dry, f.wet);
  }

  const before = u.speed, wasOff = Math.abs(u.altitude - u.orderedAltitude) > 15;
  u.speed = Math.max(min * 0.8, u.speed + accel * dt);
  u.verticalSpeed = vs;
  u.altitude += vs * dt;
  u.pos = destination(u.pos, u.course, ((before + u.speed) / 2) * dt);
  if (u.fuel > 0 && wasOff && Math.abs(u.altitude - u.orderedAltitude) <= 15) {
    emit('levelled', u, `${u.name} is level at ${Math.round(u.orderedAltitude / FOOT / 100) * 100} ft.`);
  }
  if (u.altitude <= Math.max(0, terrain.elevation(u.pos) ?? 0)) {
    u.status = 'lost';
    u.altitude = Math.max(0, terrain.elevation(u.pos) ?? 0);
    u.speed = u.verticalSpeed = u.fuelFlow = 0;
    emit('unitLost', u, `${u.name} has gone down${u.fuel <= 0 ? ' out of fuel' : ''}.`);
  }
}

// ---------- for planning: the same physics, in coarse steps ----------

/** Turning circle at a speed, in the ordinary manoeuvring turn. */
export const airTurnRadius = (perf: Performance, speed: number): number => (speed * speed) / (G * Math.sqrt(perf.get('turnLoad') ** 2 - 1));

/** Slow and economical: about the speed that stays up longest. */
export const loiterSpeed = (u: Unit, perf: Performance, altitude: number): number => {
  const lim = speedLimits(u, perf, altitude);
  return Math.min(lim.max, 1.35 * lim.min);
};

/** Kilograms per second while circling. */
export function holdBurn(u: Unit, perf: Performance, altitude: number, speed: number): number {
  const air = atmosphere(altitude), f = forces(u, perf, air, mass(u, perf), speed, HOLD_LOAD);
  return fuelFlow(perf, air, f.mach, f.drag, f.dry, f.wet);
}

/** How far before a waypoint to start down so as to be level at it. */
export const descentDistance = (perf: Performance, drop: number, speed: number): number =>
  drop <= 0 ? 0 : speed * (drop / perf.get('descentRateMax') + 25);

/**
 * Flies a ghost along a leg at a set speed: climbs at once, comes down as late as possible, and
 * burns fuel as moveAir does. Changes the ghost's fuel and altitude; true if it got to the height in time.
 */
export function flyGhost(g: Unit, perf: Performance, dist: number, speed: number, altitude: number): boolean {
  const steps = Math.max(1, Math.ceil(dist / speed / 20)), dt = dist / speed / steps;
  for (let i = 0; i < steps; i++) {
    const air = atmosphere(g.altitude), m = mass(g, perf), f = forces(g, perf, air, m, speed, 1), left = dist - i * speed * dt;
    const thrustMax = f.drag > f.dry * 0.97 ? f.wet : f.dry;
    let vs = 0;
    if (altitude > g.altitude) vs = Math.min(perf.get('climbRateMax'), Math.max(0, ((thrustMax - f.drag) * speed) / (m * G)), (altitude - g.altitude) / dt);
    else if (left <= descentDistance(perf, g.altitude - altitude, speed) + speed * dt) vs = -Math.min(perf.get('descentRateMax'), (g.altitude - altitude) / dt);
    g.altitude += vs * dt;
    g.fuel = Math.max(0, g.fuel - fuelFlow(perf, air, f.mach, Math.max(0, f.drag + (m * G * vs) / speed), f.dry, f.wet) * dt);
  }
  return Math.abs(g.altitude - altitude) < 150;
}
