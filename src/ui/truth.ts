import type { World } from '../sim/world';
import { drawSilhouette } from './silhouette';
import type { View } from './view';

/** For testing only, switched on by adding ?truth to the address: every unit where it really is. */
export function drawTruth(ctx: CanvasRenderingContext2D, view: View, world: World, side: string): void {
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  for (const u of world.units) {
    if (u.side === side) continue;
    const { x, y } = view.toScreen(u.pos);
    ctx.save(); ctx.translate(x, y); ctx.globalAlpha = 0.75;
    const size = drawSilhouette(ctx, world.performance(u).sheet, u.course, '#d9c8ff', view.metresPerPixel(u.pos.lat));
    ctx.font = 'italic 11px system-ui'; ctx.fillStyle = '#d9c8ff'; ctx.fillText(`${u.name} (truth)`, 0, -size / 2 - 4);
    ctx.restore();
  }
}
