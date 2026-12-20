import { DEG, Quat, Vec3 } from './quat';
import { correctedQ, toCamera, Correction } from './camera-model';

// ---------- Detection ----------

export interface Blob {
  x: number; // centroid, image pixels
  y: number;
  radius: number; // equivalent radius, pixels
  peak: number;
}

/**
 * Finds the sun in a luminance image: the brightest saturated, compact blob within
 * `searchRadius` pixels of the predicted position. Returns null if there is none, or if
 * the bright region is too large to be the sun (sky or a white wall).
 */
export function detectSun(
  lum: Uint8Array,
  w: number,
  h: number,
  predicted: [number, number],
  searchRadius: number,
  maxBlobRadius: number,
): Blob | null {
  const [px, py] = predicted;
  const x0 = Math.max(0, Math.floor(px - searchRadius));
  const x1 = Math.min(w - 1, Math.ceil(px + searchRadius));
  const y0 = Math.max(0, Math.floor(py - searchRadius));
  const y1 = Math.min(h - 1, Math.ceil(py + searchRadius));
  if (x0 > x1 || y0 > y1) return null;
  const r2 = searchRadius * searchRadius;

  let peak = -1;
  let pi = -1;
  for (let y = y0; y <= y1; y++) {
    const dy = y - py;
    for (let x = x0; x <= x1; x++) {
      const dx = x - px;
      if (dx * dx + dy * dy > r2) continue;
      const v = lum[y * w + x];
      if (v > peak) {
        peak = v;
        pi = y * w + x;
      }
    }
  }
  if (peak < 248) return null;

  const th = Math.max(235, peak - 10);
  const maxArea = Math.PI * maxBlobRadius * maxBlobRadius;
  const seen = new Uint8Array(w * h);
  const stack = [pi];
  seen[pi] = 1;
  let n = 0;
  let sx = 0;
  let sy = 0;
  let bx0 = w, bx1 = 0, by0 = h, by1 = 0;
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w;
    const y = (i - x) / w;
    n++;
    if (n > maxArea) return null;
    sx += x;
    sy += y;
    if (x < bx0) bx0 = x;
    if (x > bx1) bx1 = x;
    if (y < by0) by0 = y;
    if (y > by1) by1 = y;
    const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
    for (const j of nb) {
      if (j >= 0 && !seen[j] && lum[j] >= th) {
        seen[j] = 1;
        stack.push(j);
      }
    }
  }
  // Compactness: a round blob fills about π/4 of its bounding box; reject streaks.
  const boxArea = (bx1 - bx0 + 1) * (by1 - by0 + 1);
  if (n >= 9 && n / boxArea < 0.45) return null;
  return { x: sx / n + 0.5, y: sy / n + 0.5, radius: Math.sqrt(n / Math.PI), peak };
}

/** RGBA → luminance (Rec. 601). */
export function luminance(rgba: Uint8ClampedArray, out?: Uint8Array): Uint8Array {
  const n = rgba.length / 4;
  const lum = out && out.length === n ? out : new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    lum[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  }
  return lum;
}

// ---------- Estimation ----------

interface Sample {
  t: number;
  screenQ: Quat;
  sun: Vec3; // true sun direction, ENU
  u: number; // detected position, in units of the frame's long side
  v: number;
  aw: number; // frame width / long side
  ah: number; // frame height / long side
}

export type LockState = 'locked' | 'corrected' | 'compass';

const SIGMA_PX = 0.004; // detection noise, long-side units (~0.25°)
const PRIOR_YAW = 45 * DEG;
const PRIOR_PITCH = 3 * DEG;
const WINDOW_MS = 30000;
const MAX_SAMPLES = 120;

/**
 * Estimates the heading and tilt corrections, and the field of view, from sun detections.
 * Each sample pairs where the sun was seen in the frame with where the sensors say the
 * camera pointed; a small least-squares fit finds the corrections that make them agree.
 * The field of view is pinned by its prior until the sun has been seen at different
 * distances from the frame centre.
 */
export class SunLock {
  yaw = 0;
  pitch = 0;
  fov: number; // degrees, current estimate
  fovSd = Infinity; // degrees, uncertainty of the fitted FOV
  private priorFov: number;
  private priorFovSd = 6 * DEG;
  private samples: Sample[] = [];
  private lastSeen = -Infinity;
  private everSeen = false;

  constructor(fov: number) {
    this.fov = fov;
    this.priorFov = fov;
  }

  get correction(): Correction {
    return { yaw: this.yaw, pitch: this.pitch };
  }

  /** Set the FOV prior; `sdDeg` is how sure we are (small once measured from motion). */
  setFovPrior(fov: number, sdDeg: number): void {
    this.priorFovSd = sdDeg * DEG;
    this.setManualFov(fov);
  }

  setManualFov(fov: number): void {
    this.priorFov = fov;
    this.fov = fov;
    this.fovSd = Infinity;
    if (this.samples.length) this.solve();
  }

  reset(): void {
    this.samples = [];
    this.yaw = 0;
    this.pitch = 0;
    this.fov = this.priorFov;
    this.fovSd = Infinity;
    this.everSeen = false;
    this.lastSeen = -Infinity;
  }

  state(now = performance.now()): LockState {
    if (now - this.lastSeen < 1500) return 'locked';
    return this.everSeen ? 'corrected' : 'compass';
  }

  add(screenQ: Quat, sun: Vec3, px: [number, number], frame: { w: number; h: number }, now = performance.now()): void {
    const L = Math.max(frame.w, frame.h);
    this.samples.push({ t: now, screenQ, sun, u: px[0] / L, v: px[1] / L, aw: frame.w / L, ah: frame.h / L });
    while (this.samples.length > MAX_SAMPLES || (this.samples.length && now - this.samples[0].t > WINDOW_MS)) this.samples.shift();
    this.lastSeen = now;
    this.everSeen = true;
    this.solve();
  }

  /** Internals for a diagnostics file: the fit, its priors, and each sample with its leftover error. */
  snapshot(now = performance.now()): object {
    const p = [this.yaw, this.pitch, this.fov * DEG];
    return {
      state: this.state(now),
      yawDeg: this.yaw / DEG,
      pitchDeg: this.pitch / DEG,
      fov: this.fov,
      fovSd: this.fovSd,
      priorFov: this.priorFov,
      priorFovSd: this.priorFovSd / DEG,
      msSinceSeen: this.lastSeen === -Infinity ? null : now - this.lastSeen,
      samples: this.samples.map((s) => {
        const pr = this.predict(s, p);
        return {
          ageMs: now - s.t,
          screenQ: s.screenQ,
          sun: s.sun,
          u: s.u,
          v: s.v,
          aw: s.aw,
          ah: s.ah,
          // Fitted minus seen, in long-side units (multiply by the long side for pixels).
          residual: pr ? [pr[0] - s.u, pr[1] - s.v] : null,
        };
      }),
    };
  }

  private predict(s: Sample, p: number[]): [number, number] | null {
    const c = toCamera(correctedQ(s.screenQ, { yaw: p[0], pitch: p[1] }), s.sun);
    if (c[2] >= -1e-6) return null;
    const f = 0.5 / Math.tan(p[2] / 2);
    return [s.aw / 2 + (f * c[0]) / -c[2], s.ah / 2 - (f * c[1]) / -c[2]];
  }

  private residuals(p: number[], weights?: number[]): number[] {
    const r: number[] = [];
    this.samples.forEach((s, i) => {
      const pr = this.predict(s, p);
      const w = weights ? weights[i] : 1;
      if (!pr) {
        r.push(0, 0);
        return;
      }
      r.push(((pr[0] - s.u) / SIGMA_PX) * w, ((pr[1] - s.v) / SIGMA_PX) * w);
    });
    r.push(p[0] / PRIOR_YAW, p[1] / PRIOR_PITCH, (p[2] - this.priorFov * DEG) / this.priorFovSd);
    return r;
  }

  solve(): void {
    if (!this.samples.length) return;
    let p = [this.yaw, this.pitch, this.fov * DEG];
    let cov: number[][] | null = null;
    for (let iter = 0; iter < 8; iter++) {
      // Huber weights: down-weight detections far from the current fit (reflections, flare).
      const r0 = this.residuals(p);
      const weights = this.samples.map((_, i) => {
        const e = Math.hypot(r0[2 * i], r0[2 * i + 1]);
        return e <= 3 ? 1 : Math.sqrt(3 / e);
      });
      const r = this.residuals(p, weights);
      const J: number[][] = [];
      const h = [1e-5, 1e-5, 1e-5];
      for (let k = 0; k < 3; k++) {
        const pk = p.slice();
        pk[k] += h[k];
        const rk = this.residuals(pk, weights);
        J.push(rk.map((v, i) => (v - r[i]) / h[k]));
      }
      // Normal equations: (JᵀJ) dp = −Jᵀr
      const A = [0, 1, 2].map((a) => [0, 1, 2].map((b) => dot(J[a], J[b])));
      const g = [0, 1, 2].map((a) => -dot(J[a], r));
      const dp = solve3(A, g);
      if (!dp) break;
      p = p.map((v, k) => v + dp[k]);
      p[2] = Math.min(120 * DEG, Math.max(20 * DEG, p[2]));
      cov = invert3(A);
      if (Math.hypot(dp[0], dp[1], dp[2]) < 1e-7) break;
    }
    this.yaw = p[0];
    this.pitch = p[1];
    this.fov = p[2] / DEG;
    this.fovSd = cov ? Math.sqrt(Math.max(0, cov[2][2])) / DEG : Infinity;
  }
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function det3(m: number[][]): number {
  return (
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  );
}

function invert3(m: number[][]): number[][] | null {
  const d = det3(m);
  if (!d) return null;
  const c = (r: number, k: number) => {
    const rows = [0, 1, 2].filter((i) => i !== r);
    const cols = [0, 1, 2].filter((i) => i !== k);
    const v = m[rows[0]][cols[0]] * m[rows[1]][cols[1]] - m[rows[0]][cols[1]] * m[rows[1]][cols[0]];
    return ((r + k) % 2 ? -v : v) / d;
  };
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => c(j, i)));
}

function solve3(A: number[][], b: number[]): number[] | null {
  const inv = invert3(A);
  if (!inv) return null;
  return inv.map((row) => dot(row, b));
}
