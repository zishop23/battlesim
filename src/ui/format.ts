import type { LatLon } from '../sim/geo';
import { NM } from '../sim/measure';

const pad = (n: number, w: number) => String(n).padStart(w, '0');

function angle(value: number, width: number, pos: string, neg: string): string {
  const tenths = Math.round(Math.abs(value) * 600), deg = Math.floor(tenths / 600);
  return `${pad(deg, width)}°${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}′${value < 0 ? neg : pos}`;
}
export const formatPosition = (p: LatLon): string => `${angle(p.lat, 2, 'N', 'S')} ${angle(p.lon, 3, 'E', 'W')}`;
export const formatNm = (m: number): string => `${(m / NM).toFixed(m < 10 * NM ? 1 : 0)} nm`;
export const whole = (n: number): string => Math.round(n).toLocaleString('en-US');

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return '–';
  const m = Math.round(seconds / 60), h = Math.floor(m / 60);
  return h >= 48 ? `${Math.floor(h / 24)} d ${h % 24} h` : h ? `${h} h ${pad(m % 60, 2)} min` : `${m} min`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function formatTime(ms: number, seconds = true): string {
  const d = new Date(ms);
  return `${pad(d.getUTCHours(), 2)}:${pad(d.getUTCMinutes(), 2)}${seconds ? `:${pad(d.getUTCSeconds(), 2)}` : ''}`;
}
export const formatDate = (ms: number): string => { const d = new Date(ms); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
/** Taiwan time, the theatre's local time. */
export const LOCAL_OFFSET = 8 * 3600e3;
