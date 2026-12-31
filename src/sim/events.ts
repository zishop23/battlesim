import type { Side } from './unit';

/**
 * How much a report needs the player. Critical and alert slow time compression; a notice waits in
 * the alert list without slowing anything; a log entry is only written down.
 */
export type Level = 'critical' | 'alert' | 'notice' | 'log';

/** Every kind of report and its usual level; later steps add kinds here. */
export const EVENT_LEVEL = {
  combat: 'notice', impact: 'alert',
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
  pingHeard: 'critical',
  orderComplete: 'alert',
  fuelLow: 'alert',
  fuelOut: 'critical',
  shoalStop: 'alert',
  unitLost: 'critical',
  missionStarted: 'log',
  waypoint: 'log',
  missionComplete: 'notice',
  missionReturn: 'notice',
  overTarget: 'notice',
  timeMissed: 'alert',
  unitIdle: 'alert',
  landing: 'log',
  landed: 'log',
  aircraftReady: 'notice',
  launched: 'log',
  goingHome: 'notice',
  refuelling: 'log',
  refuelled: 'notice',
  refuelFailed: 'alert',
  tankerOnStation: 'log',
} as const satisfies Record<string, Level>;

export type EventKind = keyof typeof EVENT_LEVEL;
export interface SimEvent { id: number; tick: number; side: Side; unitId: string; kind: EventKind; level: Level; text: string; trackId?: number }
/** Needs the player now: slows time. */
export const isAlert = (e: SimEvent): boolean => e.level === 'critical' || e.level === 'alert';
