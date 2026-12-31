import { expect, it } from 'vitest';
import { parseTime, showTime } from '../src/ui/times';

it('reads and shows times as the player types them', () => {
  const start = Date.UTC(2027, 3, 10, 22), at = (s: string, after = 0) => parseTime(s, start, after);
  expect(at('22:30')).toEqual({ clock: 1800 }); expect(at('01:00')).toEqual({ clock: 3 * 3600 }); expect(at('2230')).toEqual({ clock: 1800 }); expect(at('22:30:15')).toEqual({ clock: 1815 });
  expect(at('22:30', 3600)).toEqual({ clock: 86400 + 1800 }); // already gone today
  expect(at('H')).toEqual({ h: 0 }); expect(at('h-20')).toEqual({ h: -1200 }); expect(at('H−1:30')).toEqual({ h: -5400 }); expect(at('H + 5')).toEqual({ h: 300 });
  expect(at('')).toBeUndefined(); for (const s of ['25:00', 'noon', 'H-', '12:75']) expect(at(s)).toBeNull();
  for (const s of ['22:30', 'H−20', 'H+1:30', 'H', '22:30:15', 'H−0:05:30']) expect(showTime(at(s)!, start)).toBe(s);
});
