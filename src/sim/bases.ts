import type { Performance } from './datasheet';
import type { EventKind } from './events';
import { bearing, distance, wrap360 } from './geo';
import { NM, clamp } from './measure';
import { cruiseBurn, descentDistance, speedLimits } from './movement/air';
import type { Unit } from './unit';

export interface BaseContext {
  time: number; units: Unit[];
  unit(id: string): Unit | undefined;
  performance(u: Unit): Performance;
  emit(kind: EventKind, u: Unit, text: string): void;
  sendHome(u: Unit): void;
  /** Metres still to fly to a tanker it is due to meet, or null when it has none to count on. */
  tankerAhead(u: Unit): number | null;
}

/** Aircraft waiting their turn circle this far out, at this height or above. */
const PATTERN = 5 * NM, TOUCHDOWN = 1.2 * NM, PATTERN_HEIGHT = 600;
/** Kept in hand on top of the fuel the way back needs: a share of a full tank, and minutes for the pattern. */
const RESERVE = 0.08, WAIT = 15 * 60;

/** Why this aircraft cannot use that base, or null if it can. */
export function cannotLand(u: Unit, base: Unit | undefined, ctx: Pick<BaseContext, 'performance' | 'units'>): string | null {
  const sheet = base && ctx.performance(base).sheet.base;
  if (!base || !sheet || base.side !== u.side || base.status !== 'active') return 'no such base';
  if (sheet.serves === 'carrier' && !ctx.performance(u).sheet.carrier) return `${ctx.performance(u).sheet.shortName} cannot land on a carrier`;
  if (ctx.units.filter((x) => x.aboard?.baseId === base.id && x !== u).length >= Math.floor(ctx.performance(base).base!.get('spots'))) return `${base.name} is full`;
  return null;
}

/** Fuel needed to fly back to a base from here at cruising speed, with the reserve. */
export function fuelToReach(u: Unit, base: Pick<Unit, 'pos' | 'speed'>, perf: Performance): number {
  const height = Math.max(u.altitude, perf.get('cruiseAltitude') * 0.6), speed = clamp(perf.get('cruiseSpeed'), speedLimits(u, perf, height).min, speedLimits(u, perf, height).max);
  const closing = Math.max(speed * 0.5, speed - base.speed); // a carrier may be going away
  return cruiseBurn(u, perf, height, speed) * (distance(u.pos, base.pos) / closing + WAIT) + RESERVE * perf.get('fuelCapacity');
}

/** Fuel needed to get to a tanker this far off, with a little in hand for finding it. */
export function fuelToTanker(u: Unit, metres: number, perf: Performance): number {
  const height = Math.max(u.altitude, perf.get('cruiseAltitude') * 0.6), lim = speedLimits(u, perf, height), speed = clamp(perf.get('cruiseSpeed'), lim.min, lim.max);
  return (cruiseBurn(u, perf, height, speed) * metres) / speed + 0.04 * perf.get('fuelCapacity');
}

/** Steers a unit that is coming in to land, before it moves. Touches down once close, low and the deck is free. */
export function approach(u: Unit, perf: Performance, ctx: BaseContext): void {
  if (u.nav.kind !== 'land') return;
  const base = ctx.unit(u.nav.baseId), refused = cannotLand(u, base, ctx);
  if (!base || refused) {
    u.nav = { kind: 'hold' };
    ctx.emit('unitIdle', u, `${u.name} cannot land: ${refused ?? 'the base is gone'}. Circling.`);
    return;
  }
  const d = distance(u.pos, base.pos), b = ctx.performance(base).base!, lim = speedLimits(u, perf, u.altitude), deck = base.deck ??= { launchAt: 0, recoverAt: 0 };
  const near = d < 12 * NM, slow = clamp(1.5 * lim.min, lim.min, lim.max);
  u.orderedSpeed = near ? slow : clamp(perf.get('cruiseSpeed'), lim.min, lim.max);
  if (d < descentDistance(perf, u.altitude - PATTERN_HEIGHT, u.speed) + 15 * NM) u.orderedAltitude = PATTERN_HEIGHT;
  const low = u.altitude < PATTERN_HEIGHT + 400, free = ctx.time >= deck.recoverAt;
  if (d < TOUCHDOWN && low && free) {
    deck.recoverAt = ctx.time + b.get('recoveryInterval');
    deck.launchAt = Math.max(deck.launchAt, deck.recoverAt);
    u.status = 'landed'; u.homeId = base.id; u.pos = { ...base.pos }; u.altitude = 0; u.speed = u.verticalSpeed = u.fuelFlow = 0;
    u.nav = { kind: 'hold' }; u.aboard = { baseId: base.id, state: 'waiting', readyAt: Infinity };
    ctx.emit('landed', u, `${u.name} has landed at ${base.name} with ${Math.round((100 * u.fuel) / perf.get('fuelCapacity'))}% fuel.`);
    return;
  }
  // Straight in when it can touch down; otherwise round the pattern until the deck is free.
  const wait = near && (!free || !low);
  u.nav.course = wait ? wrap360(bearing(u.pos, base.pos) - 90 + clamp((d - PATTERN) / PATTERN, -1, 1) * 80) : bearing(u.pos, base.pos);
}

/** Refuelling, taking off, and turning back while there is still fuel to do it. */
export function runBases(ctx: BaseContext): void {
  const { time } = ctx;
  for (const u of ctx.units) {
    const a = u.aboard;
    if (u.status === 'active' && u.domain === 'air' && u.homeId && u.standing.returnToBase && u.nav.kind !== 'land' && time % 30 === 0) {
      const base = ctx.unit(u.homeId), perf = ctx.performance(u);
      const ahead = ctx.tankerAhead(u);
      if (ahead !== null && (u.nav.kind === 'refuel' || u.fuel > fuelToTanker(u, ahead, perf))) continue; // it will fill up on the way
      if (u.fuel > 0 && base && !cannotLand(u, base, ctx) && u.fuel <= fuelToReach(u, base, perf)) {
        ctx.emit('goingHome', u, `${u.name} is going back to ${base.name}: ${Math.round((100 * u.fuel) / perf.get('fuelCapacity'))}% fuel is what the way back needs.`);
        ctx.sendHome(u);
      }
    }
    if (u.status !== 'landed' || !a) continue;
    const base = ctx.unit(a.baseId);
    if (!base || base.status !== 'active') { u.status = 'lost'; delete u.aboard; ctx.emit('unitLost', u, `${u.name} is lost with its base.`); continue; }
    u.pos = { ...base.pos };
    const b = ctx.performance(base).base!, perf = ctx.performance(u), deck = base.deck ??= { launchAt: 0, recoverAt: 0 };
    if (a.state === 'waiting') {
      const busy = ctx.units.filter((x) => x.aboard?.baseId === base.id && x.aboard.state === 'servicing').length;
      if (busy >= Math.floor(b.get('crews'))) continue;
      a.state = 'servicing';
      a.readyAt = time + Math.round(b.get('turnaround') + b.get('refuelTime') * (1 - u.fuel / perf.get('fuelCapacity')));
    } else if (a.state === 'servicing' && time >= a.readyAt) {
      a.state = 'ready'; u.fuel = perf.get('fuelCapacity'); u.fuelLowWarned = false; delete u.given;
      ctx.emit('aircraftReady', u, `${u.name} is refuelled and ready at ${base.name}.`);
    } else if (a.state === 'launching' && time >= deck.launchAt) {
      deck.launchAt = time + b.get('launchInterval');
      deck.recoverAt = Math.max(deck.recoverAt, deck.launchAt);
      takeOff(u, base, perf); delete u.aboard;
      ctx.emit('launched', u, `${u.name} is airborne from ${base.name}.`);
    }
  }
}

/** Puts an aircraft in the air just off its base, at climbing speed. */
export function takeOff(u: Unit, base: Unit, perf: Performance): void {
  u.status = 'active'; u.pos = { ...base.pos }; u.altitude = PATTERN_HEIGHT; u.course = base.course;
  u.speed = 1.3 * speedLimits(u, perf, PATTERN_HEIGHT).min;
  u.orderedSpeed = perf.get('cruiseSpeed'); u.orderedAltitude = perf.get('cruiseAltitude'); u.nav = { kind: 'hold' };
}
