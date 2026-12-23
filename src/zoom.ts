import type { Cover } from './camera-model';

const MAX_ZOOM = 8;

/** Pinch, wheel and pan on the frozen view: a display-space transform p → p·z + t, applied on top of the cover fit. */
export class Zoom {
  z = 1;
  tx = 0;
  ty = 0;

  reset(): void {
    this.z = 1;
    this.tx = this.ty = 0;
  }

  apply(c: Cover): Cover {
    return { scale: c.scale * this.z, ox: c.ox * this.z + this.tx, oy: c.oy * this.z + this.ty };
  }

  /** Scale by k about display point (mx, my), then move by (dx, dy); keep the screen covered. */
  private by(k: number, mx: number, my: number, dx = 0, dy = 0): void {
    const z = Math.max(1, Math.min(MAX_ZOOM, this.z * k));
    k = z / this.z;
    this.z = z;
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.tx = Math.min(0, Math.max(w - w * z, k * (this.tx - mx) + mx + dx));
    this.ty = Math.min(0, Math.max(h - h * z, k * (this.ty - my) + my + dy));
  }

  /** Listen for gestures on `el`; they count only while `active()`. */
  enable(el: HTMLElement, active: () => boolean): void {
    const pts = new Map<number, { x: number; y: number }>();
    const pinch = () => {
      const [a, b] = [...pts.values()];
      return { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
    };
    el.addEventListener('pointerdown', (e) => {
      if (active()) pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    });
    el.addEventListener('pointermove', (e) => {
      const last = pts.get(e.pointerId);
      if (!active() || !last) return;
      const now = { x: e.clientX, y: e.clientY };
      if (pts.size === 2) {
        const before = pinch();
        pts.set(e.pointerId, now);
        const after = pinch();
        if (before.d > 0) this.by(after.d / before.d, before.mx, before.my, after.mx - before.mx, after.my - before.my);
      } else if (pts.size === 1) {
        // One finger pans the zoomed picture.
        this.by(1, 0, 0, now.x - last.x, now.y - last.y);
        pts.set(e.pointerId, now);
      }
    });
    const up = (e: PointerEvent) => pts.delete(e.pointerId);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    // Trackpad pinch and ctrl/⌘-scroll arrive as wheel events.
    el.addEventListener(
      'wheel',
      (e) => {
        if (!active()) return;
        e.preventDefault();
        this.by(Math.exp(-e.deltaY / 200), e.clientX, e.clientY);
      },
      { passive: false },
    );
  }
}
