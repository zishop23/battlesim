import type { Side } from './unit';

/** What can be reported. Alerts also slow time compression; later steps add kinds here. */
export const EVENT_LEVEL = {
  order: 'log',
  levelled: 'log',
  shoalAhead: 'log',
  orderRefused: 'log',
  sensorReady: 'log',
  contactNew: 'log',
  contactClassified: 'log',
  contactLost: 'log',
  contactRegained: 'log',
  contactHostile: 'alert',
  pingHeard: 'alert',
  orderComplete: 'alert',
  fuelLow: 'alert',
  fuelOut: 'alert',
  shoalStop: 'alert',
  unitLost: 'alert',
} as const satisfies Record<string, 'log' | 'alert'>;

export type EventKind = keyof typeof EVENT_LEVEL;
export interface SimEvent { id: number; tick: number; side: Side; unitId: string; kind: EventKind; text: string; trackId?: number }
export const isAlert = (e: SimEvent): boolean => EVENT_LEVEL[e.kind] === 'alert';
