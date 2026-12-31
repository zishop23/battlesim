import type { Performance } from '../datasheet';
import { destination } from '../geo';
import { KNOT, clamp } from '../measure';
import type { Terrain } from '../terrain';
import type { Unit } from '../unit';
import type { MoveContext } from './index';
import { moveSurface } from './surface';

/** Metres of water kept under the keel. */
const KEEL_CLEARANCE = 20;
export const SNORKEL_SPEED = 8 * KNOT;

/** The depth of a submarine, positive down. */
export const depthOf = (u: Unit): number => Math.max(0, -u.altitude);
/** Water a submarine must have to stay dived at all. */
export const divingWater = (perf: Performance): number => perf.get('periscopeDepth') + KEEL_CLEARANCE;
/** Masts can be raised: radio, radar intercept and the snorkel work. */
export const atPeriscopeDepth = (u: Unit, perf: Performance): boolean => depthOf(u) <= perf.get('periscopeDepth') + 1;

/** Deepest it may go here, from its test depth and the bottom under it and ahead. */
export function depthLimit(terrain: Terrain, u: Unit, perf: Performance): number {
  let floor = Infinity;
  const ahead = u.speed * 90 + 400;
  for (let d = 0; d <= ahead; d += 400) floor = Math.min(floor, -(terrain.elevation(destination(u.pos, u.course, d)) ?? -5000));
  return clamp(floor - KEEL_CLEARANCE, 0, perf.get('testDepth'));
}

/** Speed above which the propeller cavitates: the deeper, the faster. (SUBSIM.) */
export const cavitationSpeed = (perf: Performance, depth: number): number => perf.get('cavitationSpeed') + (depth / 30) * KNOT;

/** Radiated noise in dB. (SUBSIM's subSL.) */
export function submarineNoise(u: Unit, perf: Performance): number {
  const v = u.speed / KNOT, quiet = perf.get('quietSpeed') / KNOT, depth = depthOf(u), cavitates = cavitationSpeed(perf, depth) / KNOT;
  let noise = perf.signatures.get('baseNoise') + 20 * Math.log10(Math.max(v, 2) / 5);
  if (v > quiet) noise += (v - quiet) * 1.3;
  if (v > cavitates) noise += 12 + (v - cavitates) * 0.8;
  if (v > quiet * 1.5) noise += perf.signatures.get('plantNoise');
  if (depth < 12) noise += 3;
  return u.snorkelling ? Math.max(noise, perf.signatures.get('baseNoise') + 32) : noise;
}

export function moveSubsurface(u: Unit, perf: Performance, ctx: MoveContext): void {
  moveSurface(u, perf, ctx, divingWater(perf), 2 * KNOT); // a flat battery still turns the screw slowly
  const depth = depthOf(u), goal = Math.min(-u.orderedAltitude, depthLimit(ctx.terrain, u, perf));
  // Planes need water flowing over them: a slow boat changes depth slowly.
  const rate = Math.min(perf.get('depthRate'), 0.3 + 0.13 * (u.speed / KNOT));
  const change = clamp(goal - depth, -rate * ctx.dt, rate * ctx.dt), wasOff = Math.abs(goal - depth) > 0.5;
  u.altitude = -(depth + change);
  u.verticalSpeed = -change / ctx.dt;
  if (wasOff && Math.abs(goal - depthOf(u)) <= 0.5) ctx.emit('levelled', u, `${u.name} is at ${Math.round(goal)} m.`);
  if (u.snorkelling && (!atPeriscopeDepth(u, perf) || u.speed > SNORKEL_SPEED + 0.3)) {
    u.snorkelling = false;
    ctx.emit('order', u, `${u.name}: snorkel lowered, too ${atPeriscopeDepth(u, perf) ? 'fast' : 'deep'}.`);
  }
  u.fuelFlow = perf.at('fuelBurn', u.speed) - (u.snorkelling ? perf.get('chargeRate') : 0);
}
