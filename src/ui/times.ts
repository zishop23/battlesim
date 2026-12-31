import type { TimeSpec } from '../sim/missions/types';

const pad = (n: number): string => String(n).padStart(2, '0');

/**
 * Reads a time as the player types it: "14:30" or "14:30:20" is the next such UTC time after
 * `after`; "H", "H-20" (minutes) and "H+1:30" (hours and minutes) are set against H-hour.
 * Returns undefined for an empty box and null for something that is not a time.
 */
export function parseTime(text: string, startMs: number, after: number): TimeSpec | undefined | null {
  const s = text.trim().toUpperCase().replace(/[−–]/g, '-').replace(/\s+/g, '');
  if (!s) return undefined;
  const h = /^H(?:([+-])(?:(\d{1,2}):)?(\d{1,4})(?::(\d{2}))?)?$/.exec(s);
  if (h) return { h: h[1] ? (h[1] === '-' ? -1 : 1) * (Number(h[2] ?? 0) * 3600 + Number(h[3]) * 60 + Number(h[4] ?? 0)) || 0 : 0 };
  const c = /^(\d{1,2}):?(\d{2})(?::(\d{2}))?Z?$/.exec(s);
  if (!c || Number(c[1]) > 23 || Number(c[2]) > 59 || Number(c[3] ?? 0) > 59) return null;
  const want = Number(c[1]) * 3600 + Number(c[2]) * 60 + Number(c[3] ?? 0), now = startMs / 1000 + after;
  let t = Math.floor(now / 86400) * 86400 + want;
  if (t < now - 1) t += 86400;
  return { clock: t - startMs / 1000 };
}

export function showTime(t: TimeSpec | undefined, startMs: number): string {
  if (!t) return '';
  if ('h' in t) return t.h === 0 ? 'H' : `H${offset(t.h)}`;
  const s = Math.round(startMs / 1000 + t.clock), sec = s % 60;
  return `${pad(Math.floor(s / 3600) % 24)}:${pad(Math.floor(s / 60) % 60)}${sec ? `:${pad(sec)}` : ''}`;
}
/** "-20", "+1:30": minutes, or hours and minutes. */
export function offset(seconds: number): string {
  const s = Math.round(Math.abs(seconds)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60, sign = seconds < 0 ? '−' : '+';
  if (sec) return `${sign}${h}:${pad(m)}:${pad(sec)}`;
  return h ? `${sign}${h}:${pad(m)}` : `${sign}${m}`;
}
