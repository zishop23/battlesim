/**
 * The only source of randomness allowed in the simulation. Its whole state is one integer,
 * so it can be stored with the rest of the world.
 */
export class Rng {
  constructor(public state: number) { this.state >>>= 0; }

  /** Uniform in [0, 1). (mulberry32) */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Bell curve with mean 0 and spread 1. */
  gauss(): number { return Math.sqrt(-2 * Math.log(1 - this.next())) * Math.cos(2 * Math.PI * this.next()); }

  /**
   * An independent stream named by a label. Each subject (a type's performance, a sensor)
   * gets its own, so adding a new one later does not change the draws of the others.
   */
  static stream(seed: number, label: string): Rng {
    let h = (seed ^ 0x811c9dc5) >>> 0;
    for (let i = 0; i < label.length; i++) h = Math.imul(h ^ label.charCodeAt(i), 0x01000193) >>> 0;
    const r = new Rng(h);
    r.next();
    return r;
  }
}

/** The value a fraction u (0-1) of the way through a triangular distribution. */
export function triangular(u: number, min: number, likely: number, max: number): number {
  if (max <= min) return likely;
  const c = (likely - min) / (max - min);
  return u < c
    ? min + Math.sqrt(u * (max - min) * (likely - min))
    : max - Math.sqrt((1 - u) * (max - min) * (max - likely));
}
