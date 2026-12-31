import type { Point, View } from './view';

export interface MapInput {
  /** Right-click, Control+click or Option+click. */
  steer(at: Point): void;
  click(at: Point): void;
  doubleClick(at: Point): void;
  move(at: Point | null): void;
  changed(): void;
}

/**
 * SUBSIM's zoom feel: follows scroll distance, about 15% for a mouse notch. A trackpad pinch
 * arrives as a wheel event with ctrlKey and small numbers, so it is scaled up.
 */
function wheelK(e: WheelEvent): number {
  const px = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1) * (e.ctrlKey ? 6 : 1);
  return Math.exp(-Math.max(-150, Math.min(150, px)) * 0.0014);
}

export function attachMapInput(canvas: HTMLCanvasElement, view: View, on: MapInput): void {
  const at = (e: MouseEvent): Point => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const down = new Map<number, Point>();
  let start: Point | null = null, dragging = false;

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    canvas.focus({ preventScroll: true });
    // On a Mac, Control+click arrives as button 0 with ctrlKey, then a contextmenu event.
    if (e.button === 2 || (e.button === 0 && (e.ctrlKey || e.altKey))) { e.preventDefault(); on.steer(at(e)); return; }
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    down.set(e.pointerId, at(e));
    if (down.size === 1) { start = at(e); dragging = false; } else dragging = true;
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = at(e), last = down.get(e.pointerId);
    on.move(p);
    if (!last) return;
    if (down.size === 2) { // touch pinch
      const other = [...down].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(last.x - other.x, last.y - other.y), now = Math.hypot(p.x - other.x, p.y - other.y);
      if (before > 10) view.zoom(now / before, { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 });
      on.changed();
    } else if (dragging || (start && Math.hypot(p.x - start.x, p.y - start.y) > 4)) {
      const from = dragging ? last : start!;
      dragging = true;
      canvas.classList.add('dragging');
      view.pan(p.x - from.x, p.y - from.y);
      on.changed();
    } else return;
    down.set(e.pointerId, p);
  });
  const up = (e: PointerEvent) => {
    if (!down.delete(e.pointerId)) return;
    canvas.classList.remove('dragging');
    if (!dragging && e.type === 'pointerup') on.click(at(e));
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('pointerleave', () => on.move(null));
  canvas.addEventListener('dblclick', (e) => on.doubleClick(at(e)));
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    view.zoom(wheelK(e), at(e));
    on.changed();
  }, { passive: false });
}
