import type { Performance } from '../datasheet';
import type { Escort } from '../missions/types';
import { bearing, destination, distance, wrap360 } from '../geo';
import { NM, clamp } from '../measure';
import type { Unit } from '../unit';
import { speedLimits } from './air';

const RAD = Math.PI / 180;
/** Aircraft guarding something too slow to fly beside circle it at this distance. */
export const ORBIT = 10 * NM;

/**
 * Works out the course and speed that bring a unit to its place beside another and keep it there:
 * the leader's own movement, plus a correction that closes the gap over a minute or two.
 */
export function keepStation(u: Unit, lead: Unit, perf: Performance, escort?: Escort): void {
  const nav = u.nav;
  if (nav.kind !== 'station') return;
  const air = u.domain === 'air',
    lim = air ? speedLimits(u, perf, u.orderedAltitude) : { min: 0, max: perf.get('maxSpeed') };
  if (air && lead.speed < lim.min) {
    // Circle: fly across the line to it, leaning in when too far out and away when too close.
    const d = distance(u.pos, lead.pos),
      lean = clamp((d - ORBIT) / ORBIT, -1, 1) * 80;
    nav.course = wrap360(bearing(u.pos, lead.pos) - 90 + lean);
    u.orderedSpeed = clamp(perf.get('cruiseSpeed'), lim.min, lim.max);
    return;
  }
  if (air && lead.domain === 'air')
    u.orderedAltitude = Math.min(
      perf.get('ceiling'),
      lead.orderedAltitude + (escort?.mode === 'high' ? (escort.above ?? 1500) : 0),
    );
  let along = lead.course;
  let place = destination(lead.pos, lead.course + (escort?.mode === 'high' ? 180 : nav.angle), nav.distance);
  if (escort?.mode === 'sweep') {
    let remaining = escort.seconds ? lead.speed * escort.seconds : escort.distance;
    place = lead.pos;
    if (lead.nav.kind === 'route')
      for (const next of lead.nav.points.slice(lead.nav.next)) {
        const leg = distance(place, next);
        along = bearing(place, next);
        if (remaining <= leg) break;
        remaining -= leg;
        place = next;
      }
    place = destination(place, along, remaining);
  }
  const gap = distance(u.pos, place),
    way = bearing(u.pos, place) * RAD;
  const close = Math.min(gap / (air ? 25 : 90), 0.9 * lim.max);
  const e = lead.speed * Math.sin(along * RAD) + close * Math.sin(way),
    n = lead.speed * Math.cos(along * RAD) + close * Math.cos(way);
  const v = Math.hypot(e, n);
  if (!air && v < 0.5) {
    u.orderedSpeed = 0;
    return;
  } // in place beside a stopped ship: do not swing about
  nav.course = wrap360(Math.atan2(e, n) / RAD);
  // Catch up briskly, without the afterburner unless the leader itself is that fast.
  u.orderedSpeed = clamp(
    v,
    lim.min,
    air ? Math.min(lim.max, Math.max(1.2 * perf.get('cruiseSpeed'), 1.15 * lead.speed)) : lim.max,
  );
}
