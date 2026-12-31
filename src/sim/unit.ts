import type { Domain } from './datasheet';
import type { LatLon } from './geo';

export type Side = string;

/** Where the unit has been told to go. Step 3's missions will issue these, not replace them. */
export type NavOrder =
  | { kind: 'none' }                                      // keep the present heading
  | { kind: 'course'; course: number }
  | { kind: 'route'; points: LatLon[]; next: number }
  | { kind: 'hold' };                                     // aircraft: circle here

/** Everything that changes about a unit. Plain data only, so the world can be compared, replayed and later saved. */
export interface Unit {
  id: string;
  side: Side;
  name: string;
  typeId: string;
  domain: Domain;
  status: 'active' | 'lost';
  pos: LatLon;
  /** Heading, degrees true. */
  course: number;
  /** Metres per second through the water or air. */
  speed: number;
  /** Metres above sea level; submarines will use negative values. */
  altitude: number;
  verticalSpeed: number;
  /** Kilograms aboard, and kilograms per second being burned. */
  fuel: number;
  fuelFlow: number;
  fuelLowWarned: boolean;
  nav: NavOrder;
  orderedSpeed: number;
  orderedAltitude: number;
}
