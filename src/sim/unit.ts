import type { Domain, Performance, SensorSheet } from './datasheet';
import type { LatLon } from './geo';

export type Side = string;

/** Where the unit has been told to go. Missions set these through World.issue like any other order. */
export type NavOrder =
  | { kind: 'none' }                                      // keep the present heading
  | { kind: 'course'; course: number }
  | { kind: 'route'; points: LatLon[]; next: number; /** Go round again, from this point on. */ loopFrom?: number }
  /** Go to a base and land there. `course` is worked out each step, since a carrier moves. */
  | { kind: 'land'; baseId: string; course: number }
  /**
   * Refuel from a tanker until `upTo` of a full tank. joining: on the way to it. waiting: beside it, for a turn.
   * contact: hooking up, then taking fuel from `readyAt`. `taken` is kilograms so far.
   */
  | { kind: 'refuel'; tankerId: string; upTo: number; state: 'joining' | 'waiting' | 'contact'; readyAt: number; taken: number; course: number }
  | { kind: 'hold' }                                      // aircraft: circle here
  /** Keep a place beside another unit: degrees off its bow, and metres away. `course` is worked out each step. */
  | { kind: 'station'; leadId: string; angle: number; distance: number; course: number };

/** Everything that changes about a unit. Plain data only, so the world can be compared, replayed and later saved. */
export interface Unit {
  id: string;
  side: Side;
  name: string;
  typeId: string;
  domain: Domain;
  /** landed: at a base, out of everyone's sight. */
  status: 'active' | 'landed' | 'lost';
  pos: LatLon;
  /** Heading, degrees true. */
  course: number;
  /** Metres per second through the water or air. */
  speed: number;
  /** Metres above sea level; submarines use negative values. */
  altitude: number;
  verticalSpeed: number;
  /** Kilograms aboard, and kilograms per second being burned. */
  fuel: number;
  fuelFlow: number;
  fuelLowWarned: boolean;
  nav: NavOrder;
  orderedSpeed: number;
  orderedAltitude: number;
  /** Conventional submarines: running the diesels through a mast to charge the battery. */
  snorkelling?: boolean;
  /** Aircraft: the base it goes back to, and what is happening to it while it is there. */
  homeId?: string;
  aboard?: { baseId: string; state: 'waiting' | 'servicing' | 'ready' | 'launching'; readyAt: number };
  /** Bases: when the runway or deck is next free. */
  deck?: { launchAt: number; recoverAt: number };
  /** Tankers: kilograms passed to others since taking off. */
  given?: number;
  sensors: SensorState;
  standing: StandingOrders;
  /** 0 is undamaged, 1 is destroyed. Nothing causes damage until step 4. */
  damage: number;
}

/** What the unit may do without asking. Read by step 4's weapons; until then nothing fires. */
export interface StandingOrders {
  /** hold: never fire. tight: only at contacts known to be hostile. free: at anything not known to be friendly or neutral. */
  weapons: 'hold' | 'tight' | 'free';
  /** Shoot down incoming weapons and evade, even when holding fire. */
  selfDefence: boolean;
  /** Aircraft: go back to base when there is only fuel enough left to get there. */
  returnToBase: boolean;
}

/** What the crew has switched on or put in the water. */
export interface SensorState {
  /** Which radars transmit: none, only the navigation set, or all. */
  radar: RadarMode;
  /** Broadcasting identity and position to everyone in radio range. Receiving needs no switch. */
  ais: boolean;
  /** Active sonar pinging. */
  pinging: boolean;
  array: 'none' | 'stowed' | 'streaming' | 'out' | 'recovering';
  /** Simulated second at which streaming or recovery finishes. */
  arrayReady: number;
}

export type RadarMode = 'off' | 'navigation' | 'full';
/** Whether this radar is transmitting now. */
export const radiates = (u: Unit, s: SensorSheet): boolean =>
  s.kind === 'radar' && (u.sensors.radar === 'full' || (u.sensors.radar === 'navigation' && !!s.navigation));

/** Named emission states. A unit without the equipment for part of one simply leaves that part out. */
export type EmissionState = 'silent' | 'navigation' | 'radars' | 'full';
export const EMISSIONS: Record<EmissionState, { radar: RadarMode; pinging: boolean; ais: boolean; name: string }> = {
  silent: { radar: 'off', pinging: false, ais: false, name: 'silent' },
  navigation: { radar: 'navigation', pinging: false, ais: false, name: 'navigation radar only' },
  radars: { radar: 'full', pinging: false, ais: false, name: 'all radars' },
  full: { radar: 'full', pinging: true, ais: true, name: 'fully radiating' },
};
interface Fitted { radar: boolean; navigation: boolean; pinging: boolean; ais: boolean }
export function fitted(perf: Performance): Fitted {
  const all = perf.sensors;
  return {
    radar: all.some((s) => s.sheet.kind === 'radar'), navigation: all.some((s) => s.sheet.navigation),
    pinging: all.some((s) => s.figures.has('pingLevel')), ais: all.some((s) => s.sheet.kind === 'ais'),
  };
}
/** The part of a named state this unit can carry out. */
export function emissionSettings(state: EmissionState, perf: Performance): Pick<SensorState, 'radar' | 'pinging' | 'ais'> {
  const e = EMISSIONS[state], f = fitted(perf);
  return { radar: !f.radar || (e.radar === 'navigation' && !f.navigation) ? 'off' : e.radar, pinging: e.pinging && f.pinging, ais: e.ais && f.ais };
}
/** The states that differ from each other on this type. */
export function emissionStates(perf: Performance): EmissionState[] {
  const seen = new Set<string>();
  return (Object.keys(EMISSIONS) as EmissionState[]).filter((k) => {
    const s = JSON.stringify(emissionSettings(k, perf));
    return seen.has(s) ? false : !!seen.add(s);
  });
}
/** The named state its switches add up to, or null for a mixture. */
export function emissionState(u: Unit, perf: Performance): EmissionState | null {
  return emissionStates(perf).find((k) => {
    const e = emissionSettings(k, perf);
    return e.radar === u.sensors.radar && e.pinging === u.sensors.pinging && e.ais === u.sensors.ais;
  }) ?? null;
}
