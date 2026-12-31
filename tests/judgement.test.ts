import { it, expect } from 'vitest';
import { weapons, speed } from '../src/sim/combat';
import { observe, judge, type Evidence } from '../src/sim/judgement';
import type { Report } from '../src/sim/picture';
import { Rng } from '../src/sim/rng';
import { profiles } from '../src/sim/strikes';
it('scores short and sustained noisy observations without supplying a type to the classifier', () => {
  const labels = ['missile', 'fighter', 'decoy', 'unknown'];
  const missiles = [...weapons.values()].filter((w) => w.kind === 'missile');
  let real = 0,
    falseCalls = 0;
  for (const name of [...profiles, ...missiles.map((w) => w.id)]) {
    const weapon = weapons.get(name),
      results = [];
    for (const [span, n] of [
      [8, 1],
      [60, 1],
      [160, 3],
    ] as const) {
      const counts = [0, 0, 0, 0];
      for (let seed = 1; seed <= 20; seed++) {
        const rng = Rng.stream(seed, 'observations');
        let e: Evidence | undefined,
          alt = 0;
        const witnessed = rng.next() < (n === 3 ? 0.85 : 0.2);
        const v = weapon ? speed(weapon) : 250;
        for (let t = 0; t <= span; t += 5)
          for (let i = 0; i < n; i++) {
            const popup = (weapon || name === 'pop-up') && t > 65 && t < 110;
            alt =
              (popup ? 1900 : weapon || name === 'cruise' || name === 'pop-up' ? 60 : 5500) + rng.gauss() * 140;
            e = observe(
              e,
              {
                t,
                method: 'radar',
                unitId: String(i),
                altitude: alt,
                echo: (weapon?.figures.radarCrossSection?.value ?? 4) + 5 * rng.gauss(),
                guess: false,
              } as Report,
              witnessed,
              name === 'pop-up' && t > 110 ? 160 : 0,
            );
          }
        const opinion = judge(e, span, 0, v + rng.gauss() * 10, 1200 / n, alt, false);
        counts[labels.indexOf(opinion?.label ?? 'unknown')]!++;
      }
      if (span === 8) expect(counts[3]).toBe(20);
      if (span === 160 && weapon) {
        real += counts[0]!;
        falseCalls += counts[2]!;
        expect(counts[2]).toBeLessThan(10);
      }
      results.push(counts.join('/'));
    }
    console.log(name, ...results);
  }
  console.log('missile labels', real, 'false decoy labels', falseCalls);
  expect(real).toBeGreaterThan(300);
});
