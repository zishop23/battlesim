import { isAlert } from './events';
import type { Side } from './unit';
import { World } from './world';

export const RATES = [1, 2, 5, 10, 30, 60, 120, 300, 600, 1200, 1800, 3600] as const;
export const ALERT_RATE = 1;

/** Turns real seconds into fixed simulation steps. How fast it runs never changes the result, only when it arrives. */
export class TimeControl {
  paused = true;
  rate = 1;
  /** Real-time remainder not yet simulated, in simulated seconds; the screen uses it to draw between steps. */
  pending = 0;

  constructor(private world: World, private side: Side) {}

  faster(): void { this.rate = RATES.find((r) => r > this.rate) ?? this.rate; }
  slower(): void { this.rate = RATES.findLast((r) => r < this.rate) ?? this.rate; }

  /** Runs the world on. Stops at once and drops to 1x if this side gets an alert. */
  advance(realSeconds: number): void {
    if (this.paused) return;
    this.pending += realSeconds * this.rate;
    while (this.pending >= World.STEP) {
      this.pending -= World.STEP;
      const seen = this.world.events.length;
      this.world.step();
      if (this.world.events.slice(seen).some((e) => e.side === this.side && isAlert(e))) {
        this.rate = Math.min(this.rate, ALERT_RATE);
        this.pending = 0;
        return;
      }
    }
  }
}
