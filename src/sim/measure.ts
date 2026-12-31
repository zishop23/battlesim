/** The simulation works in SI (metres, seconds, kilograms) and degrees. Other units exist only in data files and on screen. */
export const NM = 1852;
export const KNOT = NM / 3600;
export const FOOT = 0.3048;
export const POUND = 0.45359237;
export const POUND_FORCE = 4.4482216;
export const G = 9.80665;

const TO_SI: Record<string, number> = {
  '': 1, ratio: 1, g: 1, mach: 1, deg: 1, 'deg/s': 1,
  m: 1, ft: FOOT, nm: NM, m2: 1, ft2: FOOT * FOOT,
  's': 1, 'm/s': 1, kn: KNOT, 'ft/min': FOOT / 60, 'm/s2': 1,
  kg: 1, lb: POUND, t: 1000,
  'kg/h': 1 / 3600, 'lb/min': POUND / 60, 'lb/h': POUND / 3600,
  N: 1, lbf: POUND_FORCE,
  dB: 1, dBsm: 1, dBm: 1, 'W/sr': 1, Hz: 1, GHz: 1e9, km: 1000, min: 60,
  'lb/lbf/h': POUND / POUND_FORCE / 3600, // specific fuel consumption, to kg per newton-second
};

export function toSI(value: number, unit: string): number {
  const k = TO_SI[unit];
  if (k === undefined) throw new Error(`Unknown unit "${unit}"`);
  return value * k;
}

export const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
