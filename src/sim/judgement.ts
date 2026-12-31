import type { Report } from './picture';
import { turnBetween } from './geo';

/** All evidence comes from delivered reports, never the source object's type or identifier. */
export interface Evidence {
  sensors: string[];
  looks: number;
  sum: number;
  squares: number;
  echoes: number;
  release: boolean;
  low: boolean;
  rose: boolean;
  returned: boolean;
  initial?: number;
  heading?: number;
  turn: number;
  last: number;
}
export function observe(old: Evidence | undefined, r: Report, near: boolean, heading?: number) {
  const e: Evidence = old ?? {
    sensors: [],
    looks: 0,
    sum: 0,
    squares: 0,
    echoes: 0,
    release: near,
    low: false,
    rose: false,
    returned: false,
    turn: 0,
    last: -1,
  };
  const id = r.unitId + '/' + (r.sensor ?? r.method);
  if (!e.sensors.includes(id)) e.sensors.push(id);
  if (r.guess) return e;
  e.looks++;
  if (r.echo !== undefined) {
    e.sum += r.echo;
    e.squares += r.echo * r.echo;
    e.echoes++;
  }
  if (r.t <= e.last) return e;
  e.last = r.t;
  if (r.altitude !== undefined) {
    e.initial ??= r.altitude;
    if (r.altitude < 450) {
      e.low = true;
      if (e.rose) e.returned = true;
    }
    if (e.low && r.altitude > 1300) e.rose = true;
  }
  if (heading !== undefined) {
    if (e.heading !== undefined) e.turn = Math.max(e.turn, Math.abs(turnBetween(e.heading, heading)));
    e.heading = heading;
  }
  return e;
}
export function judge(
  e: Evidence | undefined,
  span: number,
  age: number,
  speed: number,
  error: number,
  alt: number | null,
  intercept: boolean,
) {
  if (!e || e.looks < 3 || span < 10 || speed < 70 || alt === null) return;
  const quality =
    Math.min(1, span / 120) * 0.27 +
    Math.min(1, e.looks / 24) * 0.24 +
    Math.min(3, e.sensors.length) * 0.1 +
    (intercept ? 0.09 : 0) +
    0.18 / (1 + error / 1200);
  const size = e.echoes ? e.sum / e.echoes : undefined;
  const stable = e.echoes >= 8 && Math.sqrt(Math.max(0, e.squares / e.echoes - (size ?? 0) ** 2)) < 6;
  const small = size !== undefined && size < -5;
  const low = alt < 450;
  const turn = e.turn > 90;
  // A release-like split, sustained return and a reversal strengthen a deception
  // hypothesis. A low-high-low path on its own remains ambiguous.
  const scores = {
    missile: (low ? 2 : 0) + (small ? 2 : 0) + (speed > 430 ? 3 : 0) + (e.release ? 0.5 : 0),
    fighter: (alt > 1000 ? 2 : 0) + (intercept ? 2 : 0) + (!small ? 1 : 0) + (turn ? 0.4 : 0),
    decoy:
      (e.release ? 2.4 : 0) +
      (e.returned ? 0.65 : 0) +
      (stable && !small ? 1 : 0) +
      (turn ? 1 : 0) +
      (low && !small ? 0.6 : 0) -
      (small ? 2 : 0),
  };
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [label, best] = ranked[0]!,
    margin = best - ranked[1]![1];
  const confidence = Math.min(0.96, quality * (0.55 + 0.15 * Math.min(3, margin))) * Math.exp(-age / 180);
  if (confidence < 0.28 || best < 1.5) return;
  return { label: label as keyof typeof scores, confidence };
}
