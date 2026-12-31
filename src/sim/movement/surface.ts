import type { Performance } from '../datasheet';
import { destination, turnBetween, wrap360 } from '../geo';
import { clamp } from '../measure';
import { type Terrain, tooShallow } from '../terrain';
import type { Unit } from '../unit';
import type { MoveContext } from './index';
import { guide } from './navigation';

export const ARRIVAL = 40; // metres

export const waterNeeded = (perf: Performance): number => perf.get('draft') + 5; // keel clearance

function shoalAhead(terrain: Terrain, u: Unit, course: number, range: number, water: number): boolean {
  for (let d = Math.min(500, range); ; d = Math.min(range, d + 500)) {
    if (tooShallow(terrain, destination(u.pos, course, d), water)) return true;
    if (d >= range) return false;
  }
}

export function moveSurface(u: Unit, perf: Performance, { dt, terrain, emit }: MoveContext, water = waterNeeded(perf), flat = 0): void {
  const R = perf.get('turnRadius'), decel = perf.get('deceleration'), enginesLost = new Set(u.arms?.disabled.filter(x => x.startsWith('propulsion:'))).size;
  const vMax = perf.get('maxSpeed') * Math.max(0, 1 - enginesLost * 0.45);
  const evade = u.arms?.evasion;
  const g = evade ? { course: evade.course, arrived: false, toGo: null } : guide(u, R, ARRIVAL);
  if (g.arrived) {
    u.nav = { kind: 'none' };
    u.orderedSpeed = 0;
    emit('orderComplete', u, `${u.name} has reached its destination and is stopping.`);
  }

  let target = u.fuel > 0 ? Math.min(evade ? vMax : u.orderedSpeed, vMax) : Math.min(u.orderedSpeed, flat);
  if (g.toGo !== null) target = Math.min(target, Math.sqrt(2 * decel * 0.9 * g.toGo));

  // The bridge does not run its own ship aground: it stops and reports.
  if (target > 0 || u.speed > 0.5) {
    const range = Math.min(g.toGo ?? Infinity, (u.speed * u.speed) / (2 * decel) + 400);
    if (shoalAhead(terrain, u, u.course, range, water)) {
      const swinging = Math.abs(turnBetween(u.course, g.course)) > 2;
      if (!swinging || shoalAhead(terrain, u, g.course, range, water)) {
        if (target > 0) emit('shoalStop', u, `${u.name} is stopping: shoal water or land ahead.`);
        u.nav = { kind: 'none' };
        u.orderedSpeed = 0;
      }
      target = 0; // while swinging onto a clear heading, twist on the engines
    }
  }

  const rate = Math.max((u.speed / R) * (180 / Math.PI), perf.get('twistRate'));
  const wanted = u.arms?.disabled.includes('steering') ? 0 : u.fuel > 0 || u.speed > 1 ? turnBetween(u.course, g.course) : 0;
  const turn = clamp(wanted, -rate * dt, rate * dt);
  u.course = wrap360(u.course + turn);
  target *= 1 - (perf.get('turnSpeedLoss') * Math.abs(turn)) / (rate * dt);

  const before = u.speed;
  if (u.speed < target) {
    // Full power against drag that grows with the square of speed.
    const a = perf.get('acceleration') * Math.max(0.03, 1 - (u.speed / vMax) ** 2);
    u.speed = Math.min(target, u.speed + a * dt);
  } else {
    u.speed = Math.max(target, u.speed - decel * dt);
  }
  u.pos = destination(u.pos, u.course, ((before + u.speed) / 2) * dt);
  u.fuelFlow = u.fuel > 0 ? perf.at('fuelBurn', Math.max(u.speed, u.speed > before ? target : 0)) : 0;
}
