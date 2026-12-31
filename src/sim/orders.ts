import type { LatLon } from './geo';
import type { Side } from './unit';

/**
 * Every order to a unit, from the player now and from missions and the enemy AI later, is one
 * of these. World.issue() is the only way to change what a unit does, and it keeps a log, so a
 * run is fully described by its seed, its scenario and its orders.
 */
export type Order =
  | { type: 'course'; course: number }
  /** Right-click steering: turn toward this point now and keep that heading. */
  | { type: 'steer'; toward: LatLon }
  /** Follow these waypoints; one point is a plain destination. `append` adds to a route in progress. */
  | { type: 'route'; points: LatLon[]; append?: boolean }
  /** Metres per second. */
  | { type: 'speed'; speed: number }
  /** Metres above sea level. */
  | { type: 'altitude'; altitude: number }
  /** Ships stop, aircraft circle where they are. */
  | { type: 'stop' }
  /** Emission control: all of the unit's radars on or off. */
  | { type: 'radar'; on: boolean }
  | { type: 'activeSonar'; on: boolean }
  /** Broadcast who and where this ship is, as merchant ships do. */
  | { type: 'ais'; on: boolean }
  | { type: 'towedArray'; out: boolean };

export interface Command { side: Side; unitId: string; order: Order }
export interface LoggedCommand extends Command { tick: number }
export type OrderResult = { ok: true } | { ok: false; reason: string };
