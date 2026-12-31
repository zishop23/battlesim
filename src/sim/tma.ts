import { NM } from './measure';

/*
 * Bearings-only target motion analysis, ported from SUBSIM (solveTMA). It finds the position and
 * steady velocity that best fit a run of bearings taken from moving listeners, and how uncertain
 * the answer is. A listener that never turns gets a long thin answer; one that turns, or two apart, a short one.
 */

/** A bearing in a flat local frame: metres east and north, seconds, degrees. */
export interface Sight { t: number; x: number; y: number; bearing: number; sigma: number }
export interface Solution { x: number; y: number; vx: number; vy: number; /** 1-sigma variances of position. */ xx: number; xy: number; yy: number; vv: number; fit: number }

type Vec = number[];
const RAD = Math.PI / 180;

function invert(m: number[][]): number[][] | null {
  const n = m.length, a = m.map((r, i) => r.concat(r.map((_, j) => (i === j ? 1 : 0))));
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[p]![c]!)) p = r;
    if (Math.abs(a[p]![c]!) < 1e-14) return null;
    [a[c], a[p]] = [a[p]!, a[c]!];
    const d = a[c]![c]!;
    for (let j = 0; j < 2 * n; j++) a[c]![j]! /= d;
    for (let r = 0; r < n; r++) {
      const f = a[r]![c]!;
      if (r !== c && f) for (let j = 0; j < 2 * n; j++) a[r]![j]! -= f * a[c]![j]!;
    }
  }
  return a.map((r) => r.slice(n));
}

/** Works in nautical miles and hours inside, so the sums stay well scaled. */
function normal(sights: Sight[], now: number, X: Vec, speedWeight: number) {
  const A = [0, 1, 2, 3].map(() => [0, 0, 0, 0]), B = [0, 0, 0, 0];
  let cost = 0;
  for (const o of sights) {
    const tau = (o.t - now) / 3600, dx = X[0]! + X[2]! * tau - o.x / NM, dy = X[1]! + X[3]! * tau - o.y / NM;
    const r2 = Math.max(dx * dx + dy * dy, 1e-4), off = o.bearing * RAD - Math.atan2(dx, dy);
    const r = Math.atan2(Math.sin(off), Math.cos(off)), w = 1 / (o.sigma * RAD) ** 2;
    const J = [dy / r2, -dx / r2, (tau * dy) / r2, (-tau * dx) / r2];
    cost += w * r * r;
    for (let i = 0; i < 4; i++) { B[i]! += w * J[i]! * r; for (let j = 0; j < 4; j++) A[i]![j]! += w * J[i]! * J[j]!; }
  }
  A[2]![2]! += speedWeight; A[3]![3]! += speedWeight;
  B[2]! -= speedWeight * X[2]!; B[3]! -= speedWeight * X[3]!;
  return { A, B, cost: cost + speedWeight * (X[2]! ** 2 + X[3]! ** 2) };
}

/** `likelySpeed` is the spread of speeds expected, m/s. `start` warm-starts from an earlier answer. */
export function solveMotion(sights: Sight[], now: number, likelySpeed: number, start?: Solution): Solution | null {
  const first = sights[0], last = sights[sights.length - 1];
  if (!first || !last || sights.length < 5 || last.t - first.t < 90) return null;
  const perKnot = NM / 3600, weight = 1 / (likelySpeed / perKnot) ** 2;
  let best: { X: Vec; N: ReturnType<typeof normal> } | null = null;
  const starts: Vec[] = start ? [[start.x / NM, start.y / NM, start.vx / perKnot, start.vy / perKnot]] : [];
  for (const r of [4, 15, 50, 120]) {
    starts.push([last.x / NM + Math.sin(last.bearing * RAD) * r, last.y / NM + Math.cos(last.bearing * RAD) * r, 0, 0]);
  }
  for (const s of starts) {
    let X = s, N = normal(sights, now, X, weight), damp = 1e-3;
    for (let it = 0; it < 25; it++) {
      const inv = invert(N.A.map((row, i) => row.map((v, j) => (i === j ? v * (1 + damp) : v))));
      if (!inv) break;
      const step = inv.map((row) => row.reduce((sum, v, j) => sum + v * N.B[j]!, 0));
      const Xn = X.map((v, i) => v + step[i]!), Nn = normal(sights, now, Xn, weight);
      if (Nn.cost < N.cost) {
        X = Xn; N = Nn; damp = Math.max(1e-6, damp * 0.3);
        if (Math.abs(step[0]!) + Math.abs(step[1]!) < 1e-3) break;
      } else if ((damp *= 10) > 1e6) break;
    }
    if (!X.every(Number.isFinite)) continue;
    const back = Math.atan2(X[0]! - last.x / NM, X[1]! - last.y / NM) - last.bearing * RAD;
    if (Math.cos(back) < 0.966) continue; // must lie along the latest bearing, not behind it
    if (!best || N.cost < best.N.cost) best = { X, N };
    if (start && s === starts[0] && N.cost < sights.length * 2) break; // the earlier answer still fits
  }
  const cov = best && invert(best.N.A);
  if (!best || !cov) return null;
  const X = best.X, fit = best.N.cost / Math.max(1, sights.length - 4), k = Math.max(1, fit) * NM * NM;
  return {
    x: X[0]! * NM, y: X[1]! * NM, vx: X[2]! * perKnot, vy: X[3]! * perKnot,
    xx: cov[0]![0]! * k, xy: cov[0]![1]! * k, yy: cov[1]![1]! * k, vv: ((cov[2]![2]! + cov[3]![3]!) / 2) * Math.max(1, fit) * perKnot ** 2, fit,
  };
}
