import type { PathPoint } from './astro';
import { dirFromAzAlt } from './quat';
import { View, displayPoint } from './render';

const GRAB_PX = 32;
const SLOP_PX = 4; // a tap on the sun doesn't move it

export interface SunDragHost {
  /** The view last drawn, for hit-testing touches. */
  view(): View | null;
  /** Today's path, which the sun is dragged along. */
  path(): PathPoint[] | null;
  /** Where the sun is drawn. */
  sun(): { az: number; alt: number } | null;
}

/** Dragging the sun along today's path, to see where it will be at another time of day. */
export class SunDrag {
  private picked: Date | null = null;

  constructor(private host: SunDragHost) {}

  /** The time the sun was dragged to, or null for now. A new day's path brings it back to now. */
  get time(): Date | null {
    const pts = this.host.path();
    if (this.picked && pts && (this.picked < pts[0].t || this.picked > pts[pts.length - 1].t)) this.picked = null;
    return this.picked;
  }

  reset(): void {
    this.picked = null;
  }

  /** Call before other drags are set up on `el`: the sun lies on today's line, and comes first. */
  enable(el: HTMLElement): void {
    // dx, dy: from the finger to the sun, so that it doesn't jump when grabbed.
    let drag: { id: number; x: number; y: number; dx: number; dy: number; moved: boolean } | null = null;
    el.addEventListener(
      'pointerdown',
      (e) => {
        if (drag) {
          e.stopImmediatePropagation(); // ignore extra fingers
          return;
        }
        const v = this.host.view();
        const sun = this.host.sun();
        const p = v && sun && displayPoint(v, dirFromAzAlt(sun.az, sun.alt));
        if (!p || Math.hypot(p[0] - e.clientX, p[1] - e.clientY) > GRAB_PX) return;
        e.stopImmediatePropagation();
        drag = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: p[0] - e.clientX, dy: p[1] - e.clientY, moved: false };
        el.setPointerCapture(e.pointerId);
        el.style.cursor = 'grabbing';
      },
      { capture: true },
    );
    el.addEventListener('pointermove', (e) => {
      if (drag?.id !== e.pointerId) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < SLOP_PX) return;
      drag.moved = true;
      const v = this.host.view();
      const pts = this.host.path();
      this.picked = (v && pts && timeAt(v, pts, e.clientX + drag.dx, e.clientY + drag.dy)) ?? this.picked;
    });
    const end = (e: PointerEvent) => {
      if (drag?.id !== e.pointerId) return;
      drag = null;
      el.style.cursor = '';
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
}

/** The time at the point of a drawn path nearest to display point (x, y), or null if none of it is in front. */
export function timeAt(v: View, pts: PathPoint[], x: number, y: number): Date | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const a = displayPoint(v, dirFromAzAlt(pts[i - 1].az, pts[i - 1].alt));
    const b = displayPoint(v, dirFromAzAlt(pts[i].az, pts[i].alt));
    if (!a || !b) continue;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const f = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    const d = Math.hypot(x - a[0] - f * dx, y - a[1] - f * dy);
    if (d < bestD) {
      bestD = d;
      best = pts[i - 1].t.getTime() + f * (pts[i].t.getTime() - pts[i - 1].t.getTime());
    }
  }
  return best === null ? null : new Date(best);
}
