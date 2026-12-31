import { describe, expect, it } from 'vitest';
import { silhouetteScale, silhouetteWidth } from '../src/ui/scale';
import { SHEETS, sheet } from './helpers';

/** Beam, flight deck or span in metres, from public figures. */
const WIDTH: Record<string, number> = {
  'b-2': 52.4, 'b-52h': 56.4, 'ea-18g': 13.7, 'f-35a': 10.7, 'f-35c': 13.1, 'fa-18e': 13.6, 'fa-18f': 13.6, 'h-6k': 33, 'h-6n': 33, 'j-16': 14.7, 'j-20': 13, 'kc-46a': 47.5, 'kj-500': 40,
  'cvn-68-nimitz': 76.8, 'cvn-78-ford': 78, 'ddg-51-flight-iia': 20, 'type-052d': 17, 'type-054a': 16, 'type-055': 20, 'evergreen-a-class': 61.5, valemax: 65, vlcc: 60,
};

describe('silhouettes', () => {
  it('has every ship and aircraft as wide as the real one', () => {
    for (const [id, want] of Object.entries(WIDTH)) expect(Math.abs(silhouetteWidth(sheet(id)) / want - 1), id).toBeLessThan(0.04);
    for (const s of SHEETS) if (s.domain === 'air' || s.domain === 'surface') expect(WIDTH[s.id], `${s.id} has a reference width`).toBeTruthy();
  });

  it('keeps a readable size zoomed out and true scale zoomed in', () => {
    const seen: number[] = [];
    for (const s of SHEETS) {
      const far = silhouetteScale(s, 2000), near = silhouetteScale(s, 0.4), long = far.along * s.silhouette.length, wide = far.across * silhouetteWidth(s);
      expect(Math.max(long, wide), s.id).toBeGreaterThan(30); expect(Math.max(long, wide), s.id).toBeLessThan(70); expect(wide, s.id).toBeGreaterThanOrEqual(7.99);
      expect(silhouetteScale(s, 20000)).toEqual(far); // the same however far out
      if (s.domain === 'surface' || s.domain === 'subsurface') { expect(near.along, s.id).toBeCloseTo(2.5); expect(near.across, s.id).toBeCloseTo(2.5); }
      seen.push(Math.max(long, wide));
    }
    const px = (id: string) => silhouetteScale(sheet(id), 2000).along * sheet(id).silhouette.length;
    console.log(`  zoomed out: ${Math.min(...seen).toFixed(0)}-${Math.max(...seen).toFixed(0)} px; Ford ${px('cvn-78-ford').toFixed(0)}, destroyer ${px('ddg-51-flight-iia').toFixed(0)}, frigate ${px('type-054a').toFixed(0)}`);
    expect(px('cvn-78-ford')).toBeGreaterThan(1.2 * px('ddg-51-flight-iia')); expect(px('ddg-51-flight-iia')).toBeGreaterThan(px('type-054a'));
  });
});
