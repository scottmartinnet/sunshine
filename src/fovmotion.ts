import { DEG, Quat, Vec3, angleBetween, conj, mul, rotate } from './quat';

/**
 * Field of view from motion: two frames taken at rest, before and after a turn, are
 * related by a pure rotation that the gyroscope measures accurately. For the right
 * focal length, mapping one frame through that rotation lines it up with the other;
 * we search for the FOV that gives the best alignment.
 */

export interface Gray {
  data: Float32Array;
  w: number;
  h: number;
}

/** RGBA → grayscale with a 3×3 box blur (widens the search basin, suppresses noise). */
export function toGray(rgba: Uint8ClampedArray, w: number, h: number): Gray {
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; i < w * h; i++, j += 4) g[i] = rgba[j] * 0.299 + rgba[j + 1] * 0.587 + rgba[j + 2] * 0.114;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          s += g[yy * w + xx];
          n++;
        }
      }
      out[y * w + x] = s / n;
    }
  }
  return { data: out, w, h };
}

/** Mean gradient magnitude: how much texture there is to align on. */
export function texture(img: Gray): number {
  const { data, w, h } = img;
  let s = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const i = y * w + x;
      s += Math.abs(data[i + 1] - data[i - 1]) + Math.abs(data[i + w] - data[i - w]);
      n++;
    }
  }
  return n ? s / n : 0;
}

function sample(img: Gray, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const { data, w } = img;
  const i = y0 * w + x0;
  return (
    data[i] * (1 - fx) * (1 - fy) + data[i + 1] * fx * (1 - fy) + data[i + w] * (1 - fx) * fy + data[i + w + 1] * fx * fy
  );
}

/**
 * Normalised cross-correlation between frame A mapped through rotation `m` (camera A →
 * camera B coordinates) and frame B, for a given FOV across the long side. Returns the
 * correlation and the fraction of A that lands inside B.
 */
export function alignment(a: Gray, b: Gray, m: Quat, fovDeg: number): { ncc: number; overlap: number } {
  const L = Math.max(a.w, a.h);
  const f = L / 2 / Math.tan((fovDeg * DEG) / 2);
  const cx = a.w / 2;
  const cy = a.h / 2;
  let n = 0;
  let total = 0;
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  const margin = 2;
  for (let y = margin; y < a.h - margin; y += 2) {
    for (let x = margin; x < a.w - margin; x += 2) {
      total++;
      const ray: Vec3 = [(x - cx) / f, -(y - cy) / f, -1];
      const r = rotate(m, ray);
      if (r[2] >= -1e-6) continue;
      const bx = cx + (f * r[0]) / -r[2];
      const by = cy - (f * r[1]) / -r[2];
      if (bx < 0 || by < 0 || bx >= b.w - 1 || by >= b.h - 1) continue;
      const va = a.data[y * a.w + x];
      const vb = sample(b, bx, by);
      n++;
      sa += va;
      sb += vb;
      saa += va * va;
      sbb += vb * vb;
      sab += va * vb;
    }
  }
  if (n < 50) return { ncc: -1, overlap: n / Math.max(1, total) };
  const cov = sab - (sa * sb) / n;
  const va = saa - (sa * sa) / n;
  const vb = sbb - (sb * sb) / n;
  const ncc = va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : -1;
  return { ncc, overlap: n / total };
}

export interface FovEstimate {
  fov: number;
  ncc: number;
  /**
   * How much worse the alignment gets 3° away from the best FOV, as a ratio of
   * misalignment (1 − ncc) there to at the best: a sharp optimum is trustworthy.
   */
  sharpness: number;
}

/**
 * Best FOV for a pair of rest frames. `qa`, `qb` map screen → (relative) world for each
 * frame; only their difference matters.
 */
export function estimateFov(a: Gray, b: Gray, qa: Quat, qb: Quat, lo = 30, hi = 110): FovEstimate | null {
  const m = mul(conj(qb), qa); // camera A coords → camera B coords
  const score = (fov: number) => {
    const r = alignment(a, b, m, fov);
    return r.overlap < 0.3 ? -1 : r.ncc;
  };
  // Coarse grid, then golden-section refinement around the best.
  let best = lo;
  let bestS = -Infinity;
  for (let fov = lo; fov <= hi; fov += 1) {
    const s = score(fov);
    if (s > bestS) {
      bestS = s;
      best = fov;
    }
  }
  if (bestS < 0) return null;
  let x0 = Math.max(lo, best - 1.5);
  let x1 = Math.min(hi, best + 1.5);
  const g = (Math.sqrt(5) - 1) / 2;
  let c = x1 - g * (x1 - x0);
  let d = x0 + g * (x1 - x0);
  let sc = score(c);
  let sd = score(d);
  for (let i = 0; i < 20; i++) {
    if (sc > sd) {
      x1 = d;
      d = c;
      sd = sc;
      c = x1 - g * (x1 - x0);
      sc = score(c);
    } else {
      x0 = c;
      c = d;
      sc = sd;
      d = x0 + g * (x1 - x0);
      sd = score(d);
    }
  }
  const fov = (x0 + x1) / 2;
  const ncc = score(fov);
  const side = Math.max(score(Math.max(lo, fov - 3)), score(Math.min(hi, fov + 3)));
  return { fov, ncc, sharpness: (1 - side) / Math.max(1e-9, 1 - ncc) };
}

interface Rest {
  img: Gray;
  q: Quat;
}

const MIN_TURN = 5 * DEG;
const MAX_TURN = 25 * DEG;
const MIN_TEXTURE = 4;
const MIN_NCC = 0.75;
const MIN_SHARPNESS = 1.3;
const KEEP = 15;
// Hand-held phones never read zero: allow some tremor while "still".
const STILL_SPEED = 6;

/**
 * Watches for rest → turn → rest and collects FOV estimates. The caller supplies a frame
 * grabber and the relative (gyroscope) orientation; `tick` is called regularly.
 */
export class FovFromMotion {
  private last: Rest | null = null;
  private restSince = -1;
  private captured = false;
  estimates: number[] = [];
  onEstimate: ((fov: number, count: number) => void) | null = null;

  /** Median of recent estimates, or null with fewer than 3. */
  get fov(): number | null {
    if (this.estimates.length < 3) return null;
    return median(this.estimates);
  }

  /** Spread of the estimates (median absolute deviation, degrees). */
  get spread(): number {
    if (this.estimates.length < 3) return Infinity;
    const m = median(this.estimates);
    return median(this.estimates.map((e) => Math.abs(e - m)));
  }

  /**
   * @param q relative screen orientation (gyroscope only), or null
   * @param speed rotation speed, degrees per second
   * @param grab returns the current frame as grayscale
   */
  /** Why pauses did or didn't produce an estimate, for the Settings diagnostics. */
  stats = {
    pauses: 0,
    featureless: 0,
    turnTooSmall: 0,
    turnTooBig: 0,
    noMatch: 0,
    accepted: 0,
    lastTexture: 0,
    lastTurn: 0,
    lastMatch: null as FovEstimate | null,
  };
  /** Latest rotation speed seen, degrees per second. */
  speed = 0;

  tick(now: number, q: Quat | null, speed: number, grab: () => Gray | null): void {
    if (!q) return;
    this.speed = speed;
    if (speed > STILL_SPEED) {
      this.restSince = -1;
      this.captured = false;
      return;
    }
    if (this.restSince < 0) this.restSince = now;
    if (this.captured || now - this.restSince < 400) return;
    this.captured = true;
    this.stats.pauses++;

    const img = grab();
    if (!img) return;
    this.stats.lastTexture = texture(img);
    if (this.stats.lastTexture < MIN_TEXTURE) {
      this.stats.featureless++;
      return;
    }
    const rest: Rest = { img, q };
    const prev = this.last;
    const turn = prev ? angleBetween(prev.q, q) : 0;
    if (prev) {
      this.stats.lastTurn = turn / DEG;
      if (turn < MIN_TURN) this.stats.turnTooSmall++;
      else if (turn > MAX_TURN) this.stats.turnTooBig++;
      else {
        const est = estimateFov(prev.img, img, prev.q, q);
        this.stats.lastMatch = est;
        if (est && est.ncc >= MIN_NCC && est.sharpness >= MIN_SHARPNESS && est.fov > 31 && est.fov < 109) {
          this.stats.accepted++;
          this.estimates.push(est.fov);
          if (this.estimates.length > KEEP) this.estimates.shift();
          this.onEstimate?.(est.fov, this.estimates.length);
        } else {
          this.stats.noMatch++;
        }
      }
    }
    // Keep the old rest frame if we barely moved, so slow drifts still add up to a usable turn.
    if (!prev || turn >= MIN_TURN) this.last = rest;
  }
}

function median(xs: number[]): number {
  const s = xs.slice().sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}
