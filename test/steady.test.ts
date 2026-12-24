import { expect, it } from 'vitest';
import { DEG, Quat, Vec3, axisAngle, dirFromAzAlt, mul } from '../src/quat';
import { correctedQ, focalPx, project, unproject } from '../src/camera-model';
import { SunLock, findBrightest } from '../src/sunlock';

// A sun in flickering, lopsided glare, with bright cloud patches that come and go beside it.
const W = 135, H = 240, FOV = 65, frame = { w: W, h: H };
function rng(seed: number) { return () => ((seed = (seed * 48271) % 2147483647) / 2147483647); }
const look = (az: number, el: number): Quat => mul(axisAngle([0, 0, 1], -az * DEG), axisAngle([1, 0, 0], (90 + el) * DEG));
for (const seed of [1, 2]) it(`stays steady in flickering glare (${seed})`, () => {
  const r = rng(seed * 7919), sun = dirFromAzAlt(200, 30), lock = new SunLock(), perDeg = focalPx(frame, FOV) * DEG;
  lock.setOn(true);
  const off = 10, ringErr: number[] = [], ringStep: number[] = [], offsets: number[] = [];
  let last: [number, number] | null = null;
  for (let t = 0; t < 10000; t += 100) {
    const az = 203 + 2 * Math.sin(t / 900), el = 27 + Math.sin(t / 700);
    const trueQ = look(az, el), raw = look(az - off, el);
    const [sx, sy] = project(trueQ, sun, frame, FOV)!;
    const patches = [[13, 5, 5], [-11, 9, 4], [3, -15, 6]].map(([dx, dy, s], i) => [sx + dx, sy + dy, s, 60 + 70 * Math.sin(t / (300 + 170 * i) + i) + 30 * r()]);
    const expo = 0.94 + 0.12 * r(), lum = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const d = Math.hypot(x + 0.5 - sx, y + 0.5 - sy);
      let v = 130 + 260 * Math.exp(-d / 9);
      for (const [px, py, s, a] of patches) v += Math.max(0, a) * Math.exp(-((x - px) ** 2 + (y - py) ** 2) / (2 * s * s));
      lum[y * W + x] = Math.max(0, Math.min(255, v * expo + 5 * (r() - 0.5)));
    }
    const ok = (x: number, y: number) => lock.plausible(raw, unproject([0, 0, 0, 1], [x, y], frame, FOV), sun, t);
    const p = lock.tracking(t) ? project(lock.fittedQ(raw), sun, frame, FOV) : null;
    const b = findBrightest(lum, W, H, 6 * perDeg, perDeg, ok, p);
    if (b) {
      lock.add(raw, sun, unproject([0, 0, 0, 1], [b.x, b.y], frame, FOV) as Vec3, t);
    }
    lock.step(t);
    const ring = lock.seen(t);
    if (ring) {
      const q = project(correctedQ(raw, lock.correction), ring, frame, FOV)!;
      const at: [number, number] = [q[0] - sx, q[1] - sy]; // relative to the sun
      if (last) ringStep.push(Math.hypot(at[0] - last[0], at[1] - last[1]) / perDeg);
      last = at;
      ringErr.push(Math.hypot(q[0] - sx, q[1] - sy) / perDeg);
    }
    if (t >= 3000) offsets.push(Math.abs(lock.offsetDeg - off));
  }
  expect(ringErr.length).toBeGreaterThan(85);
  expect(Math.max(...ringStep)).toBeLessThan(0.5);
  expect(Math.max(...ringErr)).toBeLessThan(1.5);
  expect(Math.max(...offsets)).toBeLessThan(1);
});
