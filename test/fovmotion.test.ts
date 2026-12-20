import { describe, expect, it } from 'vitest';
import { FovFromMotion, Gray, estimateFov } from '../src/fovmotion';
import { DEG, Quat, Vec3, axisAngle, mul, rotate } from '../src/quat';

// A textured world: brightness as a function of direction.
function scene(d: Vec3): number {
  const [x, y, z] = d;
  return (
    128 +
    30 * Math.sin(9 * x + 2 * z) +
    25 * Math.sin(13 * y - 5 * x) +
    20 * Math.sin(17 * z + 3 * y) +
    15 * Math.sin(29 * x * y + 11 * z)
  );
}

function render(q: Quat, fov: number, w = 90, h = 160): Gray {
  const f = Math.max(w, h) / 2 / Math.tan((fov * DEG) / 2);
  const data = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const r: Vec3 = [(x - w / 2) / f, -(y - h / 2) / f, -1];
      const n = Math.hypot(...r);
      data[y * w + x] = scene(rotate(q, [r[0] / n, r[1] / n, r[2] / n]));
    }
  }
  return { data, w, h };
}

const look = (az: number, el: number, roll = 0): Quat =>
  mul(mul(axisAngle([0, 0, 1], -az * DEG), axisAngle([1, 0, 0], (90 + el) * DEG)), axisAngle([0, 0, 1], roll * DEG));

describe('field of view from motion', () => {
  it('recovers the FOV from two frames and the rotation between them', () => {
    for (const trueFov of [55, 68, 80]) {
      const qa = look(100, 10);
      const qb = look(112, 14, 3);
      const est = estimateFov(render(qa, trueFov), render(qb, trueFov), qa, qb)!;
      expect(est.fov).toBeCloseTo(trueFov, 0);
      expect(est.ncc).toBeGreaterThan(0.9);
    }
  });

  it('collects estimates over rest → turn → rest', () => {
    const m = new FovFromMotion();
    const fov = 66;
    let t = 0;
    let pose = look(0, 5);
    const rest = () => {
      for (let i = 0; i < 6; i++) m.tick((t += 100), pose, 0, () => render(pose, fov));
    };
    rest();
    for (let k = 1; k <= 4; k++) {
      m.tick((t += 100), pose, 40, () => null); // turning
      pose = look(k * 10, 5 + (k % 2) * 4);
      rest();
    }
    expect(m.estimates.length).toBe(4);
    expect(m.fov!).toBeCloseTo(66, 0);
    expect(m.spread).toBeLessThan(1);
  });

  it('ignores turns that are too small', () => {
    const m = new FovFromMotion();
    let t = 0;
    for (const az of [0, 2, 0, 2]) {
      const pose = look(az, 5);
      m.tick((t += 100), pose, 40, () => null);
      for (let i = 0; i < 6; i++) m.tick((t += 100), pose, 0, () => render(pose, 66));
    }
    expect(m.estimates.length).toBe(0);
  });
});
