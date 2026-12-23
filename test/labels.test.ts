import { describe, expect, it } from 'vitest';
import { dayOf, solstices, sunPath } from '../src/astro';
import { coverFit } from '../src/camera-model';
import { DEG, axisAngle, mul } from '../src/quat';
import { LabelLayout, PathLayer, View } from '../src/render';

type Text = { s: string; x: number; y: number };

/** A canvas context that only records where text is drawn. */
function fakeCtx(texts: Text[]): CanvasRenderingContext2D {
  const own: Record<string, unknown> = {
    measureText: (s: string) => ({ width: s.length * 7.5 }),
    fillText: (s: string, x: number, y: number) => texts.push({ s, x, y }),
  };
  return new Proxy(own, { get: (o, k) => o[k as string] ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
}

describe('labels', () => {
  const place = { lat: 40.7, lon: -74, alt: 0 };
  const { june, december } = solstices(2026);
  const path = (day: { y: number; m: number; d: number }, color: string, hourPriority: number): PathLayer => ({
    pts: sunPath(place, day),
    style: { color, width: 3, hours: true, riseSet: true, hourPriority },
  });
  const layers = [path({ y: 2026, m: 3, d: 20 }, 'main', 50), path(dayOf(june), 'june', 30), path(dayOf(december), 'december', 30)];
  const frame = { w: 1080, h: 1920 };
  const [dw, dh] = [400, 800];
  const panels = [{ x0: 8, y0: 8, x1: 392, y1: 48 }, { x0: 8, y0: 687, x1: 392, y1: 792 }];

  function view(az: number, el: number, roll = 0): View {
    const q = mul(mul(axisAngle([0, 0, 1], -az * DEG), axisAngle([1, 0, 0], (90 + el) * DEG)), axisAngle([0, 0, 1], roll * DEG));
    return { q, frame, fov: 65, cover: coverFit(frame, dw, dh), dw, dh };
  }

  it('move smoothly with the view, and come and go only past the screen edges', () => {
    const layout = new LabelLayout();
    const n = 6000;
    let prev: Text[] = [];
    let drawn = 0;
    const inside = (t: Text) => t.x > 0 && t.x < dw && t.y > 0 && t.y < dh;
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const texts: Text[] = [];
      const ctx = fakeCtx(texts);
      // Twice round, looking from the ground nearly to the zenith, with some roll.
      const v = view(t * 720, 25 + 30 * Math.sin(t * 40), 8 * Math.sin(t * 55));
      layout.update(ctx, v, layers, { az: 90, alt: 8 });
      layout.draw(ctx, v, panels);
      const near = (a: Text, list: Text[]) => list.some((b) => a.s === b.s && Math.hypot(a.x - b.x, a.y - b.y) < 12);
      if (i) {
        for (const a of texts) if (inside(a)) expect(near(a, prev), `${a.s} appeared at ${a.x},${a.y}`).toBe(true);
        for (const a of prev) if (inside(a)) expect(near(a, texts), `${a.s} vanished at ${a.x},${a.y}`).toBe(true);
      }
      drawn += texts.length;
      prev = texts;
    }
    expect(drawn).toBeGreaterThan(20000);
  });

  it('do not overlap each other, and include every sunrise and sunset time', () => {
    const layout = new LabelLayout();
    const times = new Set<string>();
    for (let az = 0; az < 360; az += 10) {
      const texts: Text[] = [];
      const ctx = fakeCtx(texts);
      const v = view(az, 15);
      layout.update(ctx, v, layers, { az: 90, alt: 8 });
      layout.draw(ctx, v, panels);
      for (const a of texts) {
        if (a.s.includes(':')) times.add(a.s);
        for (const b of texts) if (a !== b) expect(Math.abs(a.x - b.x) > 8 || Math.abs(a.y - b.y) > 8, `${a.s} on ${b.s}`).toBe(true);
      }
    }
    expect(times.size).toBe(6);
  });

  it('keep their spots when the sun moves on', () => {
    const at = (layout: LabelLayout, sunAz: number) => {
      const texts: Text[] = [];
      const ctx = fakeCtx(texts);
      const v = view(120, 15);
      layout.update(ctx, v, layers, { az: sunAz, alt: 60 });
      layout.draw(ctx, v, panels);
      return texts;
    };
    const layout = new LabelLayout();
    expect(at(layout, 200)).toEqual(at(layout, 201));
  });
});
