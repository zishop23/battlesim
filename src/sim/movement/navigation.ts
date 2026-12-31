import { bearing, distance, turnBetween } from '../geo';
import type { Unit } from '../unit';

export interface Guidance { course: number; arrived: boolean; toGo: number | null }

/**
 * Turns the navigation order into the course to steer now. Rounds waypoints by starting the
 * turn early, and marks the route finished within `tolerance` of its last point.
 */
export function guide(u: Unit, turnRadius: number, tolerance: number): Guidance {
  const nav = u.nav;
  if (nav.kind === 'course' || nav.kind === 'station' || nav.kind === 'land' || nav.kind === 'refuel') return { course: nav.course, arrived: false, toGo: null };
  if (nav.kind !== 'route') return { course: u.course, arrived: false, toGo: null };

  for (;;) {
    const wp = nav.points[nav.next]!, after = nav.points[nav.next + 1];
    const d = distance(u.pos, wp), brg = bearing(u.pos, wp);
    if (!after && nav.loopFrom !== undefined) {
      if (d <= Math.max(tolerance, turnRadius)) { nav.next = nav.loopFrom; if (nav.points.length - nav.loopFrom > 1) continue; }
    } else if (!after) {
      if (d <= tolerance) return { course: u.course, arrived: true, toGo: 0 };
    } else {
      const turn = Math.abs(turnBetween(brg, bearing(wp, after)));
      const lead = turnRadius * Math.min(3, Math.tan(((Math.min(turn, 170) / 2) * Math.PI) / 180));
      if (d <= Math.max(tolerance, lead)) { nav.next++; continue; }
    }
    // A point inside the turning circle can never be reached by turning: run straight until it is outside.
    const rel = (turnBetween(u.course, brg) * Math.PI) / 180;
    const inside = Math.hypot(Math.abs(d * Math.sin(rel)) - turnRadius, d * Math.cos(rel)) < turnRadius * 0.98;
    return { course: inside ? u.course : brg, arrived: false, toGo: after || nav.loopFrom !== undefined ? null : d };
  }
}
