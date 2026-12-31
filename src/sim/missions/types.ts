import type { LatLon } from '../geo';
import type { EmissionState, Side, StandingOrders } from '../unit';

/** A moment: a simulated second, or seconds before (negative) or after the side's H-hour. */
export type TimeSpec = { clock: number } | { h: number };

export type Role='striker'|'escort'|'jammer'|'decoy carrier'|'tanker'
export type Profile='cruise'|'pop-up'|'fighter'|'route'
export interface DecoyPoint extends LatLon { altitude?:number; speed?:number; loiter?:number }
export interface Jam {from:number;until:number;heading:number;width:number;track?:number}
export interface Release { weapon:string; count:number; track?:number; profile?:Profile; route?:DecoyPoint[];signature?:string;jam?:Jam; at?:TimeSpec }
export interface StrikeTask { role:Role; jam?:Jam }
export interface Waypoint extends LatLon {
  release?:Release;
  /** When to be here. Everything timed against H-hour moves with it. */
  time?: TimeSpec;
  /** Aircraft: metres above the sea to be at on arrival. */
  altitude?: number;
  /** Aircraft: meet this tanker here and take fuel, up to this share of a full tank (full unless given). */
  refuel?: { tankerId: string; upTo?: number };
}

export type MissionKind = 'transit' | 'patrol' | 'search' | 'escort' | 'strike' | 'tanker';

/** What the player (or later the AI) asks for. Plain data; the planner and the runner work the rest out. */
export interface Escort {mode:'close'|'sweep'|'high'|'patrol';distance:number;angle:number;seconds?:number;above?:number}
export interface MissionSpec {
  escort?:Escort;
  task?:StrikeTask;
  kind: MissionKind;
  name?: string;
  /** The first is the leader, the rest keep formation on it. */
  unitIds: string[];
  /** Transit: the whole way. Patrol, search, strike and tanker: the way in. */
  route: Waypoint[];
  /** Patrol and search: corners of the area. */
  area?: LatLon[];
  /** Tanker: where to circle and wait for those it refuels. */
  station?: LatLon;
  /** Patrol, search and tanker: when to be there. */
  onStation?: TimeSpec;
  /** Search: metres between lanes. */
  laneSpacing?: number;
  /** Escort: the unit to stay with. */
  escortId?: string;
  /** Strike: a place, or a contact on the side's own plot. `time` is the time over the target. */
  target?: { pos: LatLon; trackId?: number; time?: TimeSpec };
  start?: TimeSpec;
  /** Transit and strike: be done by then. Patrol, search, escort and tanker: stop then. */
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

export interface PathPoint extends Waypoint { role: 'way' | 'track' | 'target' | 'station' | 'home' }

/** on: doing the mission. steered: the player has taken over. returning: on its way back. out: no longer part of it. */
export interface Member { unitId: string; state: 'on' | 'steered' | 'returning' | 'out' }

export interface Arrival { index: number; required: number; actual: number }

/** A tanker meeting as the plan worked it out: kilograms, and simulated seconds. Others planning on the tanker allow for it. */
export interface Meeting { index: number; tankerId: string; pos: LatLon; kg: number; start: number; end: number }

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
  packageId?:number;
  released?:number[];
  arrivals: Arrival[];
  /** Times already reported as impossible, by path index. */
  missed: number[];
  /** Checks in a row that found the next time out of reach. */
  doubt: number;
  /** Speed or height set by hand, kept until the next waypoint. */
  manual: { speed: boolean; altitude: boolean };
  /** Tanker meetings still to come or under way. */
  meetings: Meeting[];
  /** Refuelling now, at this point of the path. */
  refuelling: { index: number; tankerId: string; upTo: number } | null;
  /** Tanker: circling at its station. */
  serving: boolean;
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
