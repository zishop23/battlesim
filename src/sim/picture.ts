import type { Category, Domain } from './datasheet';
import type { EventKind } from './events';
import { type LatLon, bearing, destination, distance, turnBetween, wrap360 } from './geo';
import { KNOT, NM } from './measure';
import { type Sight, solveMotion } from './tma';
import type { Side } from './unit';

/*
 * What one side believes: tracks built from its own reports, never from the truth. Each track is a
 * position, a course and speed, and an error ellipse. Rules for bearings follow SUBSIM's enemy datum:
 * one listener gives a long strip that repeating never shortens; a second listener whose bearing
 * crosses the first, an echo, or a listener that turns and works out the motion, shortens it.
 */

export type Method = 'radar' | 'radar intercept' | 'passive sonar' | 'active sonar' | 'ping heard' | 'AIS';

/** What a report says the target is. Anything unknown is left out. */
export interface Identity { level: 0 | 1 | 2 | 3; domain: Domain; category?: Category; country?: string; typeId?: string;
  /** The ship's own name, if it broadcasts one. */
  name?: string }

export interface Report {
  /** When the sensor saw it, and when the report reaches the commander (simulated seconds). */
  t: number; due: number;
  unitId: string; method: Method;
  /** Links reports to one track. Never shown and never used by the player's screen or the AI. */
  truthId: string;
  from: LatLon; observerCourse: number; bearing: number;
  /** 1-sigma error of the bearing, degrees. */
  sigma: number;
  /** Range, or for a bearing alone a poor guess at it. 1-sigma error in metres. */
  range: number; rangeError: number; guess: boolean;
  /** A towed array cannot tell left from right: the other possible bearing. */
  mirror?: number;
  altitude?: number;
  /** Course and speed, when the target itself broadcasts them. */
  motion?: { course: number; speed: number };
  identity: Identity;
}

interface Fix {
  t: number; pos: LatLon; ve: number; vn: number;
  /** Covariance of [east, north, east speed, north speed], 1-sigma, metres and seconds. */
  P: number[][];
  /** How much more it manoeuvres than expected: 1 on a steady course, more while turning or circling. */
  unrest?: number;
  method: Method | 'bearings worked out';
}

export interface Track {
  lowAt?: number;
  poppedAt?: number;
  id: number; label: string; truthId: string; domain: Domain;
  identity: Identity;
  firstSeen: number; lastSeen: number; lost: boolean;
  fix: Fix | null; solution: Fix | null; stable: number; nextSolve: number;
  floorA: number; floorB: number;
  altitude: number | null;
  /** When each kind of sensor last reported it. */
  heard: Partial<Record<Method, number>>;
  /** The latest bearing from each unit that has only a bearing. */
  lines: { unitId: string; method: Method; t: number; from: LatLon; bearing: number; sigma: number; across: number; mirror?: number }[];
  sights: { unitId: string; t: number; from: LatLon; course: number; bearing: number; sigma: number }[];
}

export type Affiliation = 'unknown' | 'neutral' | 'hostile';

/** A track as shown to the player or the AI: an estimate at a moment, with nothing of the truth in it. */
export interface Contact {
  id: number; label: string; domain: Domain; level: 0 | 1 | 2 | 3; category?: Category; typeId?: string; name?: string; affiliation: Affiliation;
  firstSeen: number; age: number; lost: boolean; methods: Method[];
  /** Null while there are only ambiguous bearings. The ellipse is drawn at twice the likely error. */
  estimate: { pos: LatLon; a: number; b: number; angle: number; course: number; speed: number; speedError: number; method: Fix['method'] | 'chart'; stale: boolean } | null;
  altitude: number | null;
  lines: { unitId: string; method: Method; age: number; from: LatLon; bearing: number; mirror?: number }[];
}

interface Kind { deadReckon: number; wander: number; speedSpread: number; slowest: number; fastest: number; lostAfter: number; dropAfter: number; prefix: string }
/** How fast each kind of target can surprise you. `wander` is random acceleration, m²/s³. */
const KINDS: Record<Domain, Kind> = {
  surface: { deadReckon: 1200, wander: 0.01, speedSpread: 9, slowest: 5 * KNOT, fastest: 40 * KNOT, lostAfter: 240, dropAfter: 3 * 3600, prefix: 'S' },
  subsurface: { deadReckon: 1200, wander: 0.01, speedSpread: 7, slowest: 4 * KNOT, fastest: 35 * KNOT, lostAfter: 360, dropAfter: 3 * 3600, prefix: 'U' },
  air: { deadReckon: 180, wander: 25, speedSpread: 200, slowest: 100, fastest: 900, lostAfter: 90, dropAfter: 1200, prefix: 'A' },
  land: { deadReckon: Infinity, wander: 0, speedSpread: 0, slowest: 0, fastest: 0, lostAfter: Infinity, dropAfter: Infinity, prefix: 'L' }, // never moves
};
const SOLVE_EVERY = 60, SIGHTS = 80;
const RAD = Math.PI / 180;

const M_PER_DEG = 111195;
const offset = (p: LatLon, e: number, n: number): LatLon =>
  ({ lat: p.lat + n / M_PER_DEG, lon: p.lon + e / (M_PER_DEG * Math.cos(p.lat * RAD)) });
const between = (a: LatLon, b: LatLon): [number, number] => {
  const d = distance(a, b), r = bearing(a, b) * RAD;
  return [d * Math.sin(r), d * Math.cos(r)];
};

/** Covariance [ee, en, nn] of an ellipse with these half-axes, long axis along a compass angle. */
function spread(a: number, b: number, angle: number): [number, number, number] {
  const s = Math.sin(angle * RAD), c = Math.cos(angle * RAD);
  return [a * a * s * s + b * b * c * c, (a * a - b * b) * s * c, a * a * c * c + b * b * s * s];
}
function axes(p: number, q: number, r: number): { a: number; b: number; angle: number } {
  const m = (p + r) / 2, k = Math.hypot((p - r) / 2, q);
  return { a: Math.sqrt(Math.max(1, m + k)), b: Math.sqrt(Math.max(1, m - k)), angle: wrap360((Math.atan2(2 * q, r - p) / 2) / RAD) };
}

/** Carries a fix forward. Past the dead-reckoning limit the old course is not trusted: the centre stays and the area grows. */
function carry(f: Fix, t: number, k: Kind): Fix {
  const age = Math.max(0, t - f.t), d = Math.min(age, k.deadReckon), late = age - d;
  if (age === 0) return f;
  const P = f.P.map((r) => r.slice()), q = k.wander * (f.unrest ?? 1), grow = late * Math.max(k.slowest, 1.2 * Math.hypot(f.ve, f.vn)) * 0.5;
  for (const i of [0, 1]) {
    const v = i + 2;
    for (const j of [0, 1]) P[i]![j]! += d * (f.P[i + 2]![j]! + f.P[i]![j + 2]!) + d * d * f.P[i + 2]![j + 2]!;
    for (const j of [2, 3]) { P[i]![j]! += d * f.P[v]![j]!; P[j]![i] = P[i]![j]!; }
    const old = Math.sqrt(P[i]![i]! + (q * d ** 3) / 3);
    P[i]![i] = (old + grow) ** 2;
    P[i]![v]! += (q * d * d) / 2; P[v]![i] = P[i]![v]!;
    P[v]![v]! += q * age;
  }
  for (const v of [2, 3]) { // no kind of target has more speed to be wrong about than this
    const most = k.speedSpread ** 2 * 1.5, now = P[v]![v]!;
    if (now > most) for (let j = 0; j < 4; j++) { const c = Math.sqrt(most / now); P[v]![j]! *= c; P[j]![v]! *= c; }
  }
  return { ...f, t: f.t + age, pos: offset(f.pos, f.ve * d, f.vn * d), P };
}

export class Picture {
  readonly tracks: Track[] = [];
  readonly inbox: Report[] = [];
  private nextId = 1;

  constructor(readonly side: Side, private emit: (kind: EventKind, unitId: string, text: string, trackId: number) => void) {}

  receive(r: Report): void { this.inbox.push(r); }

  step(t: number): void {
    if (this.inbox.some((r) => r.due <= t)) {
      const due = this.inbox.filter((r) => r.due <= t), wait = this.inbox.filter((r) => r.due > t);
      this.inbox.length = 0; this.inbox.push(...wait);
      for (const r of due) this.take(r, t);
    }
    for (let i = this.tracks.length - 1; i >= 0; i--) {
      const k = this.tracks[i]!, kind = KINDS[k.domain], age = t - k.lastSeen;
      if (!k.lost && age > kind.lostAfter) {
        k.lost = true;
        this.emit('contactLost', '', `Lost contact ${k.label}${what(k.identity)}.`, k.id);
      }
      if (age > kind.dropAfter) this.tracks.splice(i, 1);
      else if (t >= k.nextSolve) { k.nextSolve = t + SOLVE_EVERY; this.solve(k, t); }
    }
  }

  private take(r: Report, t: number): void {
    let k = this.tracks.findLast((x) => x.truthId === r.truthId);
    // Lost for a long time without being identified: nobody can tell it is the same one, so it comes back as new.
    if (k && k.lost && k.identity.level < 3 && r.t - k.lastSeen > 900) k = undefined;
    if (!k) {
      const id = this.nextId++;
      k = {
        id, label: `${KINDS[r.identity.domain].prefix}${id}`, truthId: r.truthId, domain: r.identity.domain, identity: r.identity,
        firstSeen: r.t, lastSeen: r.t, lost: false, fix: null, solution: null, stable: 0, nextSolve: t + SOLVE_EVERY,
        floorA: Infinity, floorB: Infinity, altitude: null, heard: {}, lines: [], sights: [],
      };
      this.tracks.push(k);
      this.emit('contactNew', r.unitId, `New contact ${k.label}${what(r.identity)}, ${r.method}, bearing ${three(r.bearing)} from {${r.unitId}}.`, id);
      if (affiliation(r.identity) === 'hostile') this.emit('contactHostile', r.unitId, `${k.label} is hostile${what(r.identity)}.`, id);
    } else {
      if (k.lost) { k.lost = false; this.emit('contactRegained', r.unitId, `Regained ${k.label}${what(k.identity)}, bearing ${three(r.bearing)} from {${r.unitId}}.`, k.id); }
      this.identify(k, r);
    }
    k.lastSeen = Math.max(k.lastSeen, r.t);
    k.heard[r.method] = Math.max(k.heard[r.method] ?? 0, r.t);
    if (r.altitude !== undefined) {
      k.altitude = r.altitude;
      if (r.method === 'radar' && k.domain === 'air') {
        if (r.altitude < 450) k.lowAt = r.t;
        if (r.altitude > 1300 && k.lowAt !== undefined && r.t - k.lowAt < 90) k.poppedAt = r.t;
      }
    }
    if (r.guess) this.line(k, r); else k.lines = k.lines.filter((l) => l.unitId !== r.unitId);
    if (r.mirror === undefined) this.update(k, r);
    if (r.motion && k.fix) { // no need to work out what it says itself
      const f = k.fix, a = r.motion.course * RAD;
      f.ve = r.motion.speed * Math.sin(a); f.vn = r.motion.speed * Math.cos(a);
      for (const i of [2, 3]) { for (const j of [0, 1, 2, 3]) f.P[i]![j] = f.P[j]![i] = 0; f.P[i]![i] = 0.1; }
    }
  }

  private identify(k: Track, r: Report): void {
    const was = k.identity, now = r.identity;
    if (now.name && was.level === 3 && !was.name) k.identity = { ...was, name: now.name };
    if (now.level < was.level || (now.level === was.level && (now.country === was.country || !now.country))) return;
    const before = affiliation(was);
    k.domain = now.domain; // what sounded like a ship can turn out to be a submarine
    k.identity = { ...was, ...now };
    if (now.level > was.level && now.level >= 2) this.emit('contactClassified', r.unitId, `${k.label} classified${what(k.identity)}.`, k.id);
    if (affiliation(k.identity) === 'hostile' && before !== 'hostile') this.emit('contactHostile', r.unitId, `${k.label} is hostile${what(k.identity)}.`, k.id);
  }

  private line(k: Track, r: Report): void {
    const across = r.range * Math.sin(r.sigma * RAD) + 0.1 * NM;
    k.lines = k.lines.filter((l) => l.unitId !== r.unitId);
    k.lines.push({ unitId: r.unitId, method: r.method, t: r.t, from: r.from, bearing: r.bearing, sigma: r.sigma, across, ...(r.mirror === undefined ? {} : { mirror: r.mirror }) });
    if (r.mirror !== undefined || r.method === 'ping heard') return;
    k.sights.push({ unitId: r.unitId, t: r.t, from: r.from, course: r.observerCourse, bearing: r.bearing, sigma: r.sigma });
    if (k.sights.length > SIGHTS) k.sights.shift();
    while (k.sights.length && r.t - k.sights[0]!.t > 1800) k.sights.shift();
  }

  private update(k: Track, r: Report): void {
    const kind = KINDS[k.domain], pos = destination(r.from, r.bearing, r.range);
    const across = Math.max(30, r.range * Math.sin(r.sigma * RAD)) + (r.guess ? 0.05 * NM : 0);
    let along = r.rangeError, floorA = 0.5 * Math.max(along, across);
    const floorB = 0.5 * Math.min(along, across);
    if (r.guess) {
      floorA = 0.85 * along;
      for (const l of k.lines) {
        if (l.unitId === r.unitId || r.t - l.t > 240 || l.mirror !== undefined) continue;
        const cross = Math.abs(Math.sin((l.bearing - r.bearing) * RAD));
        if (cross > 0.42) floorA = Math.min(floorA, (Math.max(across, l.across) / cross) * 0.8);
      }
    }
    const fresh = () => {
      const [p, q, s] = spread(along, across, r.bearing), v = kind.speedSpread ** 2;
      k.fix = { t: r.t, pos, ve: 0, vn: 0, P: [[p, q, 0, 0], [q, s, 0, 0], [0, 0, v, 0], [0, 0, 0, v]], method: r.method };
      k.floorA = floorA; k.floorB = floorB;
    };
    if (!k.fix || r.t - k.fix.t > (k.domain === 'air' ? 300 : 1800)) return fresh();
    const f = carry(k.fix, r.t, kind), here = axes(f.P[0]![0]!, f.P[0]![1]!, f.P[1]![1]!);
    // The guess at range is worth nothing once the position is known better than that.
    const poor = r.guess && here.a < 0.5 * along;
    if (poor) along *= 30;
    const [mp, mq, ms] = spread(along, across, r.bearing), [de, dn] = between(f.pos, pos);
    const late = Math.max(0, f.t - r.t), slip = late * late * f.P[2]![2]!; // an older report than the last one
    const gain = () => {
      const a = f.P[0]![0]! + mp + slip, b = f.P[0]![1]! + mq, c = f.P[1]![1]! + ms + slip, det = Math.max(1e-6, a * c - b * b);
      return [c / det, -b / det, a / det] as const;
    };
    let [ia, ib, ic] = gain();
    const ie = de + f.ve * late, inn = dn + f.vn * late, off = ie * ie * ia + 2 * ie * inn * ib + inn * inn * ic;
    if (off > 100 && !r.guess) return fresh();
    // Each new position should be off by about 2 on this scale. Much more, over and over, is a target that keeps turning.
    const unrest = r.guess ? f.unrest ?? 1 : Math.max(1, Math.min(40, (f.unrest ?? 1) * Math.max(0.8, Math.min(2, Math.sqrt(Math.max(0, off) / 2)))));
    if (off > 12) { // it has turned or changed speed: trust the old motion less
      const v = (kind.speedSpread / 2) ** 2;
      f.P[2]![2]! += v; f.P[3]![3]! += v; f.P[0]![0]! += off * mp * 0.1; f.P[1]![1]! += off * ms * 0.1;
      [ia, ib, ic] = gain();
    }
    const K = f.P.map((row) => [row[0]! * ia + row[1]! * ib, row[0]! * ib + row[1]! * ic]);
    const dx = K.map((g) => g[0]! * ie + g[1]! * inn);
    const P = f.P.map((row, i) => row.map((v, j) => v - K[i]![0]! * f.P[0]![j]! - K[i]![1]! * f.P[1]![j]!));
    // Rounding would slowly pull the two halves apart, and then the whole estimate.
    for (let i = 0; i < 4; i++) for (let j = 0; j < i; j++) P[i]![j] = P[j]![i] = (P[i]![j]! + P[j]![i]!) / 2;
    k.floorA = Math.min(k.floorA, floorA); k.floorB = Math.min(k.floorB, floorB, k.floorA);
    const e = axes(P[0]![0]!, P[0]![1]!, P[1]![1]!);
    const [fp, fq, fs] = spread(Math.max(e.a, k.floorA), Math.max(e.b, k.floorB), e.angle);
    P[0]![0] = fp; P[0]![1] = P[1]![0] = fq; P[1]![1] = fs;
    const ve = f.ve + dx[2]!, vn = f.vn + dx[3]!, slow = Math.min(1, kind.fastest / Math.max(1, Math.hypot(ve, vn))); // nothing goes faster than its kind can
    k.fix = { t: f.t, pos: offset(f.pos, dx[0]!, dx[1]!), ve: ve * slow, vn: vn * slow, P, unrest, method: poor ? f.method : r.method };
  }

  /** Works out range, course and speed from the run of bearings, when that beats what is already known. */
  private solve(k: Track, t: number): void {
    const last = k.sights[k.sights.length - 1];
    if (!last || k.sights.length < 8 || t - last.t > 200) return;
    const kind = KINDS[k.domain];
    if (k.fix && t - k.fix.t < 200 && (k.fix.method === 'radar' || k.fix.method === 'active sonar' || k.fix.method === 'AIS')) { k.solution = null; k.stable = 0; return; }
    const several = k.sights.some((s) => s.unitId !== last.unitId);
    if (!several && !hasTurned(k.sights) && distance(k.sights[0]!.from, last.from) < 100 * (last.t - k.sights[0]!.t)) return; // one steady ship cannot tell range
    const origin = last.from, local = (from: typeof k.sights): Sight[] => from.map((s) => {
      const [x, y] = between(origin, s.from);
      return { t: s.t, x, y, bearing: wrap360(s.bearing + convergence(s.from, origin)), sigma: s.sigma };
    });
    let start: Parameters<typeof solveMotion>[3];
    if (k.solution) {
      const [x, y] = between(origin, carry(k.solution, last.t, kind).pos);
      start = { x, y, vx: k.solution.ve, vy: k.solution.vn, xx: 0, xy: 0, yy: 0, vv: 0, fit: 0 };
    }
    let s = solveMotion(local(k.sights), last.t, kind.speedSpread, start);
    if (s && s.fit > 2.5) s = solveMotion(local(k.sights.slice(-Math.ceil(k.sights.length / 2))), last.t, kind.speedSpread); // it has turned: use the recent half
    const range = s ? Math.hypot(s.x, s.y) : 0, size = s ? axes(s.xx, s.xy, s.yy) : null;
    if (!s || !size || s.fit > 2.5 || 2 * size.a > 0.35 * range || Math.hypot(s.vx, s.vy) > kind.fastest) { k.stable = 0; return; }
    const pos = offset(origin, s.x, s.y), least = 0.05 * NM;
    const near = k.solution && distance(carry(k.solution, last.t, kind).pos, pos) < Math.max(0.12 * range, 2 * size.a);
    k.stable = near ? k.stable + 1 : 0;
    const [p, q, r] = spread(Math.max(size.a, least), Math.max(size.b, least), size.angle);
    k.solution = { t: last.t, pos, ve: s.vx, vn: s.vy, P: [[p, q, 0, 0], [q, r, 0, 0], [0, 0, s.vv, 0], [0, 0, 0, s.vv]], method: 'bearings worked out' };
  }

  /** The picture at time t: the only thing the screen, missions and the AI may read. */
  contacts(t: number): Contact[] { return this.tracks.map((k) => show(k, t)); }
}

/** Meridians lean toward each other away from the equator; bearings taken far apart need turning into one flat frame. */
const convergence = (from: LatLon, origin: LatLon): number => (from.lon - origin.lon) * Math.sin(((from.lat + origin.lat) / 2) * RAD);

function hasTurned(sights: Track['sights']): boolean {
  const first = sights[0]!.course;
  return sights.filter((s) => Math.abs(turnBetween(first, s.course)) > 25).length >= 5;
}

function show(k: Track, t: number): Contact {
  const kind = KINDS[k.domain];
  let best: Contact['estimate'] = null;
  for (const f of [k.fix, k.stable >= 1 ? k.solution : null]) {
    if (!f) continue;
    const c = carry(f, t, kind), e = axes(c.P[0]![0]!, c.P[0]![1]!, c.P[1]![1]!);
    if (best && 2 * e.a >= best.a) continue;
    best = {
      pos: c.pos, a: 2 * e.a, b: 2 * e.b, angle: e.angle, course: wrap360(Math.atan2(c.ve, c.vn) / RAD), speed: Math.hypot(c.ve, c.vn),
      speedError: 2 * Math.sqrt((c.P[2]![2]! + c.P[3]![3]!) / 2), method: f.method, stale: t - f.t > kind.deadReckon,
    };
  }
  // A tentative judgement based on the same delayed plot for every air return.
  // Positive identification by other sensors always takes priority.
  let category = k.identity.category;
  if (!category && k.domain === 'air' && best && k.altitude !== null && k.lastSeen - k.firstSeen >= 12 && best.speed > 100) {
    if (k.poppedAt !== undefined && k.lowAt !== undefined && k.lowAt > k.poppedAt && k.lowAt - k.poppedAt < 90) category = 'decoy';
    else if (k.altitude < 450 || best.speed > 450) category = 'missile';
    else if (k.altitude > 1000) category = 'fighter';
  }
  const lines = k.lines.filter((l) => t - l.t < 180);
  const methods = (Object.keys(k.heard) as Method[]).filter((m) => t - k.heard[m]! < kind.lostAfter);
  return {
    id: k.id, label: k.label, domain: k.domain, level: k.identity.level, affiliation: affiliation(k.identity),
    ...(category ? { category } : {}), ...(k.identity.typeId ? { typeId: k.identity.typeId } : {}), ...(k.identity.name ? { name: k.identity.name } : {}),
    firstSeen: k.firstSeen, age: t - k.lastSeen, lost: k.lost, methods, estimate: best, altitude: k.altitude,
    lines: lines.map((l) => ({ unitId: l.unitId, method: l.method, age: t - l.t, from: l.from, bearing: l.bearing, ...(l.mirror === undefined ? {} : { mirror: l.mirror }) })),
  };
}

export function affiliation(i: Identity): Affiliation {
  if (i.country === 'civil' || (i.category === 'merchant ship' && !i.country)) return 'neutral';
  return i.country ? 'hostile' : 'unknown';
}

const what = (i: Identity): string => (i.name ? `: ${i.name}` : i.typeId ? `: {${i.typeId}}` : i.category ? `: ${i.category}` : '');
const three = (deg: number): string => `${String(Math.round(deg) % 360).padStart(3, '0')}°`;
