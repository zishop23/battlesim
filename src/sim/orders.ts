import type { LatLon } from './geo';
import type { PlanOrder } from './missions/types';
import type { EmissionState, RadarMode, Side, StandingOrders } from './unit';

/**
 * Every order to a unit, from the player now and from missions and the enemy AI later, is one
 * of these. World.issue() is the only way to change what a unit does, and it keeps a log, so a
 * run is fully described by its seed, its scenario and its orders.
 */
export type Order =
  | import("./combat").CombatOrder
  | { type: 'course'; course: number }
  /** Right-click steering: turn toward this point now and keep that heading. */
  | { type: 'steer'; toward: LatLon }
  /** Follow these waypoints; one point is a plain destination. `append` adds to a route in progress. */
  | { type: 'route'; points: LatLon[]; append?: boolean; /** Start at this point, and go round again from that one. */ from?: number; loopFrom?: number }
  /** Keep a place beside another of the side's units: degrees off its bow, metres away. */
  | { type: 'station'; leadId: string; angle: number; distance: number }
  /** Metres per second. */
  | { type: 'speed'; speed: number }
  /** Metres above sea level. */
  | { type: 'altitude'; altitude: number }
  /** Submarines: metres below the surface. */
  | { type: 'depth'; depth: number }
  /** Conventional submarines: raise the snorkel and charge the battery. Loud, and the mast shows on radar. */
  | { type: 'snorkel'; on: boolean }
  /** Land at this base, or at the aircraft's own. */
  | { type: 'land'; baseId?: string }
  /** Go to this tanker and take fuel, up to this share of a full tank (full unless given). */
  | { type: 'refuel'; tankerId: string; upTo?: number }
  /** Take off from the base it is at, once refuelled. */
  | { type: 'launch' }
  /** Ships stop, aircraft circle where they are. */
  | { type: 'stop' }
  /** Emission control as a named state, or switch by switch. */
  | { type: 'emissions'; state: EmissionState }
  | { type: 'radar'; mode: RadarMode }
  | { type: 'activeSonar'; on: boolean }
  /** Broadcast who and where this ship is, as merchant ships do. */
  | { type: 'ais'; on: boolean }
  | { type: 'towedArray'; out: boolean }
  /** What the unit may do without asking. */
  | { type: 'standing'; weapons?: StandingOrders['weapons']; selfDefence?: boolean; returnToBase?: boolean };

export interface UnitCommand { side: Side; unitId: string; order: Order }
/** Orders about groups, missions and H-hour rather than one unit. */
export interface PlanCommand { side: Side; plan: PlanOrder | {type:"package";hour:number;specs:import("./missions/types").MissionSpec[]} }
export type Command = UnitCommand | PlanCommand;
export type LoggedCommand = Command & { tick: number };
export type OrderResult = { ok: true } | { ok: false; reason: string };
