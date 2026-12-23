import { describe, expect, it } from 'vitest';
import { dayOf, solstices, sunPath } from '../src/astro';
import { coverFit } from '../src/camera-model';
import { DEG, axisAngle, dirFromAzAlt, mul } from '../src/quat';
import { Labels, View, displayPoint, drawCompass, drawPath, drawSun, fmtTime, horizonCrossings } from '../src/render';

/** A canvas context that only records where text is drawn. */
function fakeCtx(texts: Map<string, [number, number]>): CanvasRenderingContext2D {
  const own: Record<string, unknown> = {
    measureText: (s: string) => ({ width: s.length * 7.5 }),
    fillText: (s: string, x: number, y: number) => texts.set(s, [x, y]),
  };
  return new Proxy(own, { get: (o, k) => o[k as string] ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
}

describe('sunrise and sunset times', () => {
  const place = { lat: 40.7, lon: -74, alt: 0 };
  const { june, december } = solstices(2026);
  const paths = [
    { pts: sunPath(place, { y: 2026, m: 3, d: 20 }), color: 'main', hourPriority: 50 },
    { pts: sunPath(place, dayOf(june)), color: 'june', hourPriority: 30 },
    { pts: sunPath(place, dayOf(december)), color: 'december', hourPriority: 30 },
  ];
  const frame = { w: 1080, h: 1920 };
  const [dw, dh] = [400, 800];
  const panels = [{ x0: 4, y0: 4, x1: 396, y1: 52 }, { x0: 4, y0: 683, x1: 396, y1: 796 }];

  /** Draw a series of views; returns how often a time moved relative to its tick, and how often it was missing. */
  function sweep(views: [az: number, el: number, roll: number][]): { jumps: number; seen: number; missing: number } {
    const spots = new Map<string, number>();
    const last = new Map<string, [number, number]>();
    let jumps = 0;
    let seen = 0;
    let missing = 0;
    for (const [az, el, roll] of views) {
      const q = mul(mul(axisAngle([0, 0, 1], -az * DEG), axisAngle([1, 0, 0], (90 + el) * DEG)), axisAngle([0, 0, 1], roll * DEG));
      const v: View = { q, frame, fov: 65, cover: coverFit(frame, dw, dh), dw, dh };
      const texts = new Map<string, [number, number]>();
      const ctx = fakeCtx(texts);
      const labels = new Labels(spots);
      panels.forEach((p) => labels.reserve(p));
      drawCompass(ctx, v, labels);
      for (const p of paths) drawPath(ctx, v, p.pts, { color: p.color, width: 3, hours: true, riseSet: true, hourPriority: p.hourPriority }, labels);
      drawSun(ctx, v, 90, 8, labels);
      labels.draw(ctx, v);
      for (const p of paths) {
        for (const c of horizonCrossings(p.pts)) {
          const name = fmtTime(c.t);
          const tick = displayPoint(v, dirFromAzAlt(c.az, -0.2666));
          const at = texts.get(name);
          if (!tick || tick[0] < 0 || tick[0] > dw || tick[1] < 60 || tick[1] > 675) {
            last.delete(name);
            continue;
          }
          if (!at) {
            missing++;
            continue;
          }
          seen++;
          const off: [number, number] = [at[0] - tick[0], at[1] - tick[1]];
          const was = last.get(name);
          if (was && Math.hypot(off[0] - was[0], off[1] - was[1]) > 2) jumps++;
          last.set(name, off);
        }
      }
    }
    return { jumps, seen, missing };
  }

  const range = (n: number) => Array.from({ length: n }, (_, i) => i / (n - 1));

  it('stay put beside their ticks while turning all the way round', () => {
    const r = sweep(range(1500).map((t) => [t * 360, 8 + 3 * Math.sin(t * 60), 6 * Math.sin(t * 45)]));
    expect(r.seen).toBeGreaterThan(500);
    expect(r.jumps).toBe(0);
    expect(r.missing).toBe(0);
  });

  it('move at most once each when a panel covers them', () => {
    const r = sweep(range(600).map((t) => [90, 5 + 25 * t, 0]));
    expect(r.seen).toBeGreaterThan(300);
    expect(r.jumps).toBeLessThanOrEqual(3);
  });
});
