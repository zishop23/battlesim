import type { Domain, Performance } from '../datasheet';
import type { EventKind } from '../events';
import type { Terrain } from '../terrain';
import type { Unit } from '../unit';
import { moveAir } from './air';
import { moveSurface } from './surface';

export interface MoveContext {
  dt: number;
  terrain: Terrain;
  emit(kind: EventKind, unit: Unit, text: string): void;
}
export type Mover = (u: Unit, perf: Performance, ctx: MoveContext) => void;

/** How each domain moves. Submarines and ground units become further entries. */
export const MOVERS: Record<Domain, Mover> = { surface: moveSurface, air: moveAir };
