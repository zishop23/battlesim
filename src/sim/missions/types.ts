import type { LatLon } from '../geo';
import type { EmissionState, Side, StandingOrders } from '../unit';

/** A moment: a simulated second, or seconds before (negative) or after the side's H-hour. */
export type TimeSpec = { clock: number } | { h: number };

export interface Waypoint extends LatLon {
  /** When to be here. Everything timed against H-hour moves with it. */
  time?: TimeSpec;
  /** Aircraft: metres above the sea to be at on arrival. */
  altitude?: number;
}

export type MissionKind = 'transit' | 'patrol' | 'search' | 'escort' | 'strike';

/** What the player (or later the AI) asks for. Plain data; the planner and the runner work the rest out. */
export interface MissionSpec {
  kind: MissionKind;
  name?: string;
  /** The first is the leader, the rest keep formation on it. */
  unitIds: string[];
  /** Transit: the whole way. Patrol, search and strike: the way in. */
  route: Waypoint[];
  /** Patrol and search: corners of the area. */
  area?: LatLon[];
  /** Patrol and search: when to be at the area. */
  onStation?: TimeSpec;
  /** Search: metres between lanes. */
  laneSpacing?: number;
  /** Escort: the unit to stay with. */
  escortId?: string;
  /** Strike: a place, or a contact on the side's own plot. `time` is the time over the target. */
  target?: { pos: LatLon; trackId?: number; time?: TimeSpec };
  start?: TimeSpec;
  /** Transit and strike: be done by then. Patrol, search and escort: stop then. */
  finish?: TimeSpec;
  /** Metres per second and metres, where no time or waypoint says otherwise. */
  speed?: number;
  altitude?: number;
  /** Go back when finished. */
  thenReturn?: boolean;
  /** Where "back" is. Without it, where the mission started. */
  returnTo?: LatLon;
  /** Go back once fuel falls to this fraction, or damage reaches this one. */
  returnFuel?: number;
  returnDamage?: number;
  /** Standing orders to take up at the start. */
  emissions?: EmissionState;
  weapons?: StandingOrders['weapons'];
}

export interface PathPoint extends Waypoint { role: 'way' | 'track' | 'target' | 'home' }

/** on: doing the mission. steered: the player has taken over. returning: on its way back. out: no longer part of it. */
export interface Member { unitId: string; state: 'on' | 'steered' | 'returning' | 'out' }

export interface Arrival { index: number; required: number; actual: number }

export interface Mission {
  id: number; side: Side; name: string; spec: MissionSpec;
  status: 'waiting' | 'running' | 'complete' | 'cancelled';
  members: Member[];
  path: PathPoint[]; loopFrom: number | null;
  /** Where the leader is heading in `path`. */
  next: number;
  /** Waiting at the last point so as not to be early. */
  holding: boolean;
  /** Points passed on the way out, for ships to go back over. */
  passed: LatLon[];
  home: LatLon | null;
  /** Aircraft: height to fly at where no waypoint gives one. */
  height: number;
  arrivals: Arrival[];
  /** Times already reported as impossible, by path index. */
  missed: number[];
  /** Checks in a row that found the next time out of reach. */
  doubt: number;
  /** Speed or height set by hand, kept until the next waypoint. */
  manual: { speed: boolean; altitude: boolean };
  startedAt: number | null; endedAt: number | null;
}

export interface Group { id: number; side: Side; name: string; unitIds: string[] }

export type PlanOrder =
  | { type: 'group'; name: string; unitIds: string[] }
  | { type: 'disband'; groupId: number }
  /** The one reference time a side's plans can share. */
  | { type: 'hHour'; at: number | null }
  | { type: 'mission'; spec: MissionSpec }
  | { type: 'cancel'; missionId: number }
  /** Give a unit the player has steered by hand back to its mission. */
  | { type: 'resume'; unitId: string };

export const resolveTime = (t: TimeSpec | undefined, hHour: number | null): number | null =>
  t === undefined ? null : 'clock' in t ? t.clock : hHour === null ? null : hHour + t.h;
