import { DEG, Quat, Vec3, azAltFromDir, rotate } from './quat';
import { correctedQ, Correction } from './camera-model';

// ---------- Detection ----------

export interface Blob {
  x: number; // centroid, image pixels
  y: number;
  radius: number; // equivalent radius, pixels
  peak: number;
}

/**
 * Finds the brightest point in a luminance image: a saturated, compact blob no bigger than
 * `maxRadius`. Skies and clouds can saturate too, so the roundest blob of a fair size
 * (`fullRadius` and up; smaller ones are likelier glints) wins. When the sky around the sun
 * is nearly as bright as the sun, stricter thresholds separate the two. `accept` can turn a
 * position down.
 */
export function findBrightest(
  lum: Uint8Array,
  w: number,
  h: number,
  maxRadius: number,
  fullRadius: number,
  accept: (x: number, y: number) => boolean = () => true,
): Blob | null {
  let peak = 0;
  for (const v of lum) if (v > peak) peak = v;
  if (peak < 248) return null;
  for (const th of [Math.max(235, peak - 10), peak - 4, peak]) {
    let best: Blob | null = null;
    let bestScore = 0;
    for (const b of blobs(lum, w, h, th, peak)) {
      if (b.radius > maxRadius || b.fill < 0.45) continue;
      const score = b.fill * Math.min(1, b.radius / fullRadius);
      if (score > bestScore && accept(b.x, b.y)) {
        best = { x: b.x, y: b.y, radius: b.radius, peak };
        bestScore = score;
      }
    }
    if (best) return best;
  }
  return null;
}

/** Connected regions at or above `th`, leaving out those cut off by the image edge (their centre is unknown). */
function blobs(lum: Uint8Array, w: number, h: number, th: number, peak: number): (Blob & { fill: number })[] {
  const out: (Blob & { fill: number })[] = [];
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const visit = (j: number) => {
    if (!seen[j] && lum[j] >= th) {
      seen[j] = 1;
      stack.push(j);
    }
  };
  for (let start = 0; start < w * h; start++) {
    visit(start);
    if (!stack.length) continue;
    let n = 0;
    let sx = 0;
    let sy = 0;
    let bx0 = w, bx1 = 0, by0 = h, by1 = 0;
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w;
      const y = (i - x) / w;
      n++;
      sx += x;
      sy += y;
      if (x < bx0) bx0 = x;
      if (x > bx1) bx1 = x;
      if (y < by0) by0 = y;
      if (y > by1) by1 = y;
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (y > 0) visit(i - w);
      if (y < h - 1) visit(i + w);
    }
    if (bx0 === 0 || by0 === 0 || bx1 === w - 1 || by1 === h - 1) continue;
    // Share of the circle around the blob that it fills: 1 for a disc, low for streaks and ragged shapes.
    const side = Math.max(bx1 - bx0 + 1, by1 - by0 + 1);
    const fill = Math.min(1, n / ((Math.PI / 4) * side * side));
    out.push({ x: sx / n + 0.5, y: sy / n + 0.5, radius: Math.sqrt(n / Math.PI), peak, fill });
  }
  return out;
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

// ---------- Alignment ----------

interface Sample {
  t: number;
  screenQ: Quat;
  sun: Vec3; // true sun direction, ENU
  ray: Vec3; // where the camera saw it, unit vector in camera coordinates
}

const SIGMA = 0.25 * DEG; // detection noise
const PRIOR_PITCH = 3 * DEG;
const WINDOW_MS = 2000; // short, so the lock follows changes in the compass error
const TRACKING_MS = 1000;
const MAX_ALT_ERROR = 10; // degrees

/**
 * While on, keeps the compass aligned to the sun: each sighting pairs where the camera saw
 * the sun with where the sensors say the camera pointed, and a small least-squares fit over
 * the last moments finds the heading and tilt corrections that make them agree. Turned off,
 * it keeps the last corrections.
 */
export class SunLock {
  on = false;
  yaw = 0;
  pitch = 0;
  private samples: Sample[] = [];
  private lastSeen = -Infinity;

  get correction(): Correction {
    return { yaw: this.yaw, pitch: this.pitch };
  }

  /** Degrees added to the compass heading (clockwise positive). */
  get offsetDeg(): number {
    return this.yaw === 0 ? 0 : -this.yaw / DEG;
  }

  get corrected(): boolean {
    return this.yaw !== 0 || this.pitch !== 0;
  }

  setOn(on: boolean): void {
    this.on = on;
    this.samples = [];
    this.lastSeen = -Infinity;
  }

  /** Back to the plain compass. */
  reset(): void {
    this.samples = [];
    this.yaw = 0;
    this.pitch = 0;
  }

  /** The sun was seen within the last second. */
  tracking(now = performance.now()): boolean {
    return this.on && now - this.lastSeen < TRACKING_MS;
  }

  /**
   * Whether a bright spot can be the sun. Tilt comes from gravity and is reliable, so its
   * height must be about right; while tracking it must also be near where the sun just was.
   */
  plausible(screenQ: Quat, ray: Vec3, sun: Vec3, now = performance.now()): boolean {
    const altError = azAltFromDir(rotate(screenQ, ray)).alt - azAltFromDir(sun).alt;
    if (Math.abs(altError) > MAX_ALT_ERROR) return false;
    if (!this.tracking(now)) return true;
    const d = rotate(correctedQ(screenQ, this.correction), ray);
    return d[0] * sun[0] + d[1] * sun[1] + d[2] * sun[2] > Math.cos(6 * DEG);
  }

  add(screenQ: Quat, sun: Vec3, ray: Vec3, now = performance.now()): void {
    if (!this.on) return;
    if (!this.tracking(now)) this.samples = [];
    this.samples.push({ t: now, screenQ, sun, ray });
    while (now - this.samples[0].t > WINDOW_MS) this.samples.shift();
    this.lastSeen = now;
    this.solve();
  }

  /** Internals for a diagnostics file: the corrections, and each sample with its leftover error. */
  snapshot(now = performance.now()): object {
    return {
      on: this.on,
      tracking: this.tracking(now),
      offsetDeg: this.offsetDeg,
      pitchDeg: this.pitch / DEG,
      msSinceSeen: this.lastSeen === -Infinity ? null : now - this.lastSeen,
      samples: this.samples.map((s) => ({
        ageMs: now - s.t,
        screenQ: s.screenQ,
        sun: s.sun,
        ray: s.ray,
        residualDeg: Math.hypot(...this.error(s, this.yaw, this.pitch)) / DEG,
      })),
    };
  }

  /** Corrected direction of the sighting minus the true sun direction. */
  private error(s: Sample, yaw: number, pitch: number): Vec3 {
    const d = rotate(correctedQ(s.screenQ, { yaw, pitch }), s.ray);
    return [d[0] - s.sun[0], d[1] - s.sun[1], d[2] - s.sun[2]];
  }

  private solve(): void {
    // Start from the newest sighting's heading, however far off the compass is.
    const last = this.samples[this.samples.length - 1];
    const seen = azAltFromDir(rotate(correctedQ(last.screenQ, { yaw: 0, pitch: this.pitch }), last.ray));
    let yaw = (seen.az - azAltFromDir(last.sun).az) * DEG;
    let pitch = this.pitch;
    const h = 1e-5;
    for (let iter = 0; iter < 10; iter++) {
      // Normal equations for (yaw, pitch), with the pitch prior; the tiny yaw term only
      // keeps them solvable when the sun is overhead.
      let a = 1e-6;
      let b = 0;
      let c = 1 / PRIOR_PITCH ** 2;
      let gy = 0;
      let gp = -pitch / PRIOR_PITCH ** 2;
      for (const s of this.samples) {
        const e = this.error(s, yaw, pitch);
        const ey = this.error(s, yaw + h, pitch);
        const ep = this.error(s, yaw, pitch + h);
        // Huber weights: down-weight sightings far from the current fit (reflections, flare).
        const size = Math.hypot(...e) / SIGMA;
        const w = (size <= 3 ? 1 : 3 / size) / SIGMA ** 2;
        for (let k = 0; k < 3; k++) {
          const jy = (ey[k] - e[k]) / h;
          const jp = (ep[k] - e[k]) / h;
          a += w * jy * jy;
          b += w * jy * jp;
          c += w * jp * jp;
          gy -= w * jy * e[k];
          gp -= w * jp * e[k];
        }
      }
      const det = a * c - b * b;
      if (!(det > 0)) break;
      const dy = (c * gy - b * gp) / det;
      const dp = (a * gp - b * gy) / det;
      yaw += dy;
      pitch += dp;
      if (Math.hypot(dy, dp) < 1e-7) break;
    }
    this.yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    this.pitch = pitch;
  }
}
