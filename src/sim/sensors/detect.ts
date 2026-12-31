import type { Rng } from '../rng';

/**
 * The one detection rule every sensor uses, in decibels:
 *
 *   excess = signal at the source - loss along the path - background noise + sensor quality
 *
 * Zero excess is an even chance on one look. The signal wavers from look to look, so the chance
 * falls away smoothly with range instead of stopping at a circle.
 */
export interface Budget { signal: number; loss: number; noise: number; quality: number }

export const excess = (b: Budget): number => b.signal - b.loss - b.noise + b.quality;

/** Adds powers given in dB. */
export const dbSum = (a: number, b: number): number => {
  const hi = Math.max(a, b), lo = Math.min(a, b);
  return lo === -Infinity ? hi : hi + 10 * Math.log10(1 + 10 ** ((lo - hi) / 10));
};

/** Chance of detecting on a single look, for a signal that wavers by `spread` dB. */
export function chance(excessDb: number, spread: number): number {
  const x = excessDb / spread / Math.SQRT2, t = 1 / (1 + 0.3275911 * Math.abs(x));
  const tail = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x) / 2;
  return x >= 0 ? 1 - tail : tail;
}

/** One look. Above zero is a detection, and the size says how clear it was. */
export const look = (excessDb: number, spread: number, rng: Rng): number => excessDb + spread * rng.gauss();

/**
 * How sure an operator is that something is really there: builds up over successive looks, faster
 * for a strong signal, and drains away over misses. (SUBSIM's contact rule.)
 */
export interface Hold { count: number; held: boolean }
export function updateHold(h: Hold, seen: number, need: number): 'gained' | 'lost' | null {
  if (seen > 0) h.count = Math.min(h.count + 1 + seen / 8, need * 2);
  else h.count = Math.max(0, h.count - 0.5);
  if (!h.held && h.count >= need) { h.held = true; return 'gained'; }
  if (h.held && h.count <= 0) { h.held = false; return 'lost'; }
  return null;
}
