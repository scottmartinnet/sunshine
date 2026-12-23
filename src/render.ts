import { Quat, Vec3, dirFromAzAlt, rotate, conj } from './quat';
import { Cover, Frame, focalPx } from './camera-model';
import type { PathPoint } from './astro';

export interface View {
  q: Quat; // corrected screen → world
  frame: Frame; // video frame (or a virtual frame when there is no camera)
  fov: number;
  cover: Cover;
  dw: number; // display size, CSS pixels
  dh: number;
}

const NEAR = 0.02;
const HALO = 'rgba(0,0,0,0.55)';
const FONT = 'system-ui, -apple-system, sans-serif';

// Dark outlines instead of shadowBlur: blurred shadows on a full-screen canvas, every frame,
// cost far more than drawing each line twice.

function haloStroke(ctx: CanvasRenderingContext2D, color: string, width: number): void {
  ctx.strokeStyle = HALO;
  ctx.lineWidth = width + 2.5;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

/** World direction → camera coordinates. */
function cam(v: View, d: Vec3): Vec3 {
  return rotate(conj(v.q), d);
}

function toDisplay(v: View, c: Vec3): [number, number] {
  const f = focalPx(v.frame, v.fov);
  const u = v.frame.w / 2 + (f * c[0]) / -c[2];
  const w = v.frame.h / 2 - (f * c[1]) / -c[2];
  return [v.cover.ox + u * v.cover.scale, v.cover.oy + w * v.cover.scale];
}

export function displayPoint(v: View, d: Vec3): [number, number] | null {
  const c = cam(v, d);
  if (c[2] > -NEAR) return null;
  return toDisplay(v, c);
}

/** Add a polyline of world directions to the current path, clipped at the camera's near plane. */
function polyline(ctx: CanvasRenderingContext2D, v: View, dirs: Vec3[]): void {
  let prev: Vec3 | null = null;
  let pen = false;
  for (const d of dirs) {
    const c = cam(v, d);
    if (prev) {
      const pIn = prev[2] <= -NEAR;
      const cIn = c[2] <= -NEAR;
      if (pIn || cIn) {
        const a = pIn ? prev : clip(prev, c);
        const b = cIn ? c : clip(prev, c);
        const pa = toDisplay(v, a);
        const pb = toDisplay(v, b);
        if (!pen || !pIn) ctx.moveTo(pa[0], pa[1]);
        ctx.lineTo(pb[0], pb[1]);
        pen = cIn;
      } else {
        pen = false;
      }
    }
    prev = c;
  }
}

function clip(a: Vec3, b: Vec3): Vec3 {
  const t = (-NEAR - a[2]) / (b[2] - a[2]);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, -NEAR];
}

// ---------- Labels ----------

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface LabelReq {
  text: string;
  size: number;
  weight: number;
  color: string;
  alpha?: number;
  pill: boolean;
  priority: number;
  /** Candidate centre positions, best first. */
  at: [number, number][];
  /**
   * Names a label that keeps its spot from frame to frame: it changes only when something
   * covers that spot by more than a few pixels, and may run off the screen edge rather than move.
   */
  key?: string;
}

/**
 * Collects labels while lines are drawn, then places them all on top, best candidate
 * first, skipping spots that overlap placed labels or reserved areas (panels, the sun
 * marker). High-priority labels are placed even if every spot overlaps.
 */
export class Labels {
  private reqs: LabelReq[] = [];
  private reserved: Box[] = [];

  /** `spots`: which candidate each keyed label used last; pass the same map every frame. */
  constructor(private spots = new Map<string, number>()) {}

  reserve(b: Box): void {
    this.reserved.push(b);
  }

  add(r: LabelReq): void {
    if (r.at.length) this.reqs.push(r);
  }

  draw(ctx: CanvasRenderingContext2D, v: View): void {
    const placed: Box[] = [...this.reserved];
    const keys = new Set(this.reqs.map((r) => r.key));
    for (const k of this.spots.keys()) if (!keys.has(k)) this.spots.delete(k);
    const order = this.reqs.slice().sort((a, b) => b.priority - a.priority);
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const r of order) {
      ctx.font = `${r.weight} ${r.size}px ${FONT}`;
      const tw = ctx.measureText(r.text).width;
      const padX = r.pill ? 7 : 2;
      const padY = r.pill ? 4 : 1;
      const w = tw + padX * 2;
      const h = r.size + padY * 2;
      const boxAt = ([x, y]: [number, number]): Box => ({ x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2 });
      const onScreen = (b: Box) => b.x0 >= 4 && b.y0 >= 4 && b.x1 <= v.dw - 4 && b.y1 <= v.dh - 4;
      let spot: Box | null = null;
      const kept = r.key === undefined ? undefined : this.spots.get(r.key);
      const tries = kept === undefined ? r.at.keys() : [kept, ...r.at.keys()];
      for (const i of tries) {
        const b = boxAt(r.at[i]);
        if ((r.key !== undefined || onScreen(b)) && !placed.some((o) => overlaps(b, o, i === kept ? 6 : 0))) {
          spot = b;
          if (r.key !== undefined) this.spots.set(r.key, i);
          break;
        }
      }
      if (!spot && r.priority >= 90) spot = r.at.map(boxAt).find(onScreen) ?? null;
      if (!spot) continue;
      placed.push(spot);
      ctx.globalAlpha = r.alpha ?? 1;
      const cx = (spot.x0 + spot.x1) / 2;
      const cy = (spot.y0 + spot.y1) / 2;
      if (r.pill) {
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        roundRect(ctx, spot.x0, spot.y0, w, h, h / 2);
        ctx.fill();
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 1.25;
        ctx.stroke();
        ctx.fillStyle = r.color;
        ctx.fillText(r.text, cx, cy + 0.5);
      } else {
        ctx.strokeStyle = HALO;
        ctx.lineWidth = 3;
        ctx.strokeText(r.text, cx, cy);
        ctx.fillStyle = r.color;
        ctx.fillText(r.text, cx, cy);
      }
    }
    ctx.restore();
  }
}

/** Whether two boxes overlap by more than `slack` pixels both ways. */
function overlaps(a: Box, b: Box, slack = 0): boolean {
  return a.x0 + slack < b.x1 && a.x1 - slack > b.x0 && a.y0 + slack < b.y1 && a.y1 - slack > b.y0;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------- Paths ----------

export interface PathStyle {
  color: string;
  width: number;
  dash?: number[];
  hours?: boolean;
  /** Label priority for this path's hour numbers (higher wins when they collide). */
  hourPriority?: number;
  /** Label sunrise and sunset (hh:mm) where the path crosses the horizon. */
  riseSet?: boolean;
}

/** Opacity of the part of a path below the horizon (night). */
const NIGHT = 0.4;

/**
 * A sun path over the full 24 hours: solid above the horizon, faded below it, with
 * optional dots and 24-hour labels on each whole hour.
 */
export function drawPath(ctx: CanvasRenderingContext2D, v: View, pts: PathPoint[], s: PathStyle, labels: Labels): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.setLineDash(s.dash ?? []);

  // Split into day and night runs, each ending exactly on the horizon.
  const day: Vec3[][] = [];
  const night: Vec3[][] = [];
  let run: Vec3[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (i > 0 && pts[i - 1].alt >= H !== p.alt >= H) {
      const x = horizonCross(pts[i - 1], p);
      run.push(x);
      (pts[i - 1].alt >= H ? day : night).push(run);
      run = [x];
    }
    run.push(dirFromAzAlt(p.az, p.alt));
  }
  if (run.length > 1) (pts[pts.length - 1].alt >= H ? day : night).push(run);

  ctx.globalAlpha = NIGHT;
  ctx.beginPath();
  for (const r of night) polyline(ctx, v, r);
  haloStroke(ctx, s.color, s.width);
  ctx.globalAlpha = 1;
  ctx.beginPath();
  for (const r of day) polyline(ctx, v, r);
  haloStroke(ctx, s.color, s.width);
  ctx.setLineDash([]);

  if (s.riseSet) {
    for (const c of horizonCrossings(pts)) {
      const q = displayPoint(v, dirFromAzAlt(c.az, H));
      if (!q || q[0] < -20 || q[0] > v.dw + 20 || q[1] < -20 || q[1] > v.dh + 20) continue;
      // A short upright tick on the horizon, with the time below it.
      ctx.beginPath();
      ctx.moveTo(q[0], q[1] - 7);
      ctx.lineTo(q[0], q[1] + 7);
      haloStroke(ctx, s.color, 2);
      labels.reserve({ x0: q[0] - 3, y0: q[1] - 8, x1: q[0] + 3, y1: q[1] + 8 });
      labels.add({
        text: fmtTime(c.t),
        size: 13,
        weight: 700,
        color: s.color,
        pill: true,
        key: `${s.color} ${c.rising ? 'rise' : 'set'}`,
        // Above every hour number (they can be read off the line), below the sun's own label.
        priority: 80 + (s.hourPriority ?? 50) / 10,
        at: [
          [q[0], q[1] + 20],
          [q[0], q[1] - 20],
          [q[0] + 44, q[1] + 18],
          [q[0] - 44, q[1] + 18],
          [q[0], q[1] + 38],
          [q[0] + 44, q[1] - 18],
          [q[0] - 44, q[1] - 18],
          [q[0], q[1] - 38],
        ],
      });
    }
  }

  if (s.hours) {
    const r = s.width + 1.5;
    for (const up of [false, true]) {
      ctx.beginPath();
      for (const p of pts) {
        if (p.hour === null || (p.alt >= H) !== up) continue;
        if (p.t.getHours() === 0 && p.t.getDate() !== pts[0].t.getDate()) continue; // the closing midnight
        const q = displayPoint(v, dirFromAzAlt(p.az, p.alt));
        // Well past the edges, so a time label coming into view already keeps clear of this dot.
        if (!q || q[0] < -80 || q[0] > v.dw + 80 || q[1] < -80 || q[1] > v.dh + 80) continue;
        ctx.moveTo(q[0] + r, q[1]);
        ctx.arc(q[0], q[1], r, 0, Math.PI * 2);
        labels.add({
          text: String(p.hour),
          size: 16,
          weight: 700,
          color: s.color,
          alpha: up ? 1 : 0.7,
          pill: false,
          priority: (s.hourPriority ?? 50) - (up ? 0 : 5),
          at: [
            [q[0], q[1] - 16],
            [q[0], q[1] + 17],
          ],
        });
        labels.reserve({ x0: q[0] - r - 1, y0: q[1] - r - 1, x1: q[0] + r + 1, y1: q[1] + r + 1 });
      }
      ctx.globalAlpha = up ? 1 : NIGHT + 0.15;
      ctx.strokeStyle = HALO;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = s.color;
      ctx.fill();
    }
  }
  ctx.restore();
}

// Sunrise and sunset are when the sun's upper edge meets the horizon. Path altitudes are
// apparent (refraction already included), so that is the centre at minus its radius.
const H = -0.2666;

const timeFmt = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** Local clock time to the nearest minute, 24-hour, like the hour marks. */
export function fmtTime(t: Date): string {
  return timeFmt.format(new Date(Math.round(t.getTime() / 60000) * 60000));
}

/** Where and when a path crosses the horizon: sunrise (rising) and sunset, by interpolation. */
export function horizonCrossings(pts: PathPoint[]): { t: Date; az: number; rising: boolean }[] {
  const out: { t: Date; az: number; rising: boolean }[] = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (a.alt >= H === b.alt >= H) continue;
    const f = (H - a.alt) / (b.alt - a.alt);
    let daz = b.az - a.az;
    if (daz > 180) daz -= 360;
    if (daz < -180) daz += 360;
    out.push({
      t: new Date(a.t.getTime() + (b.t.getTime() - a.t.getTime()) * f),
      az: (a.az + daz * f + 360) % 360,
      rising: b.alt > a.alt,
    });
  }
  return out;
}

function horizonCross(a: PathPoint, b: PathPoint): Vec3 {
  const t = (H - a.alt) / (b.alt - a.alt);
  let daz = b.az - a.az;
  if (daz > 180) daz -= 360;
  if (daz < -180) daz += 360;
  return dirFromAzAlt(a.az + daz * t, H);
}

/** Horizon line with compass ticks and labels (true north). */
export function drawCompass(ctx: CanvasRenderingContext2D, v: View, labels: Labels): void {
  ctx.save();
  ctx.lineCap = 'round';
  const ring: Vec3[] = [];
  for (let az = 0; az <= 360; az += 2) ring.push(dirFromAzAlt(az, 0));
  ctx.beginPath();
  polyline(ctx, v, ring);
  const names: Record<number, string> = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
  for (let az = 0; az < 360; az += 5) {
    const major = az % 45 === 0;
    const len = major ? 2.2 : az % 15 === 0 ? 1.3 : 0.6;
    const a = displayPoint(v, dirFromAzAlt(az, 0));
    const b = displayPoint(v, dirFromAzAlt(az, len));
    if (!a || !b || a[0] < -10 || a[0] > v.dw + 10) continue;
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    const name = names[az];
    if (name) {
      labels.add({ text: name, size: 15, weight: 700, color: '#fff', pill: false, priority: 60, at: [[a[0], a[1] + 15], [a[0], b[1] - 12]] });
    } else if (az % 15 === 0) {
      labels.add({ text: `${az}°`, size: 10, weight: 500, color: 'rgba(255,255,255,0.85)', pill: false, priority: 20, at: [[a[0], a[1] + 12]] });
    }
  }
  haloStroke(ctx, 'rgba(255,255,255,0.7)', 1.25);
  ctx.restore();
}

/** The sun marker, or an arrow at the screen edge pointing toward it. Reserves its area from labels. */
export function drawSun(ctx: CanvasRenderingContext2D, v: View, az: number, alt: number, labels: Labels): void {
  const d = dirFromAzAlt(az, alt);
  const p = displayPoint(v, d);
  const color = '#ffd23f';
  const up = alt >= H;
  ctx.save();
  ctx.globalAlpha = up ? 1 : 0.6;
  ctx.lineCap = 'round';
  const inside = p && p[0] >= 0 && p[0] <= v.dw && p[1] >= 0 && p[1] <= v.dh;
  if (p && inside) {
    ctx.beginPath();
    ctx.arc(p[0], p[1], 14, 0, Math.PI * 2);
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 + Math.PI / 8;
      ctx.moveTo(p[0] + Math.cos(a) * 19, p[1] + Math.sin(a) * 19);
      ctx.lineTo(p[0] + Math.cos(a) * 25, p[1] + Math.sin(a) * 25);
    }
    haloStroke(ctx, color, 2.5);
    labels.reserve({ x0: p[0] - 27, y0: p[1] - 27, x1: p[0] + 27, y1: p[1] + 27 });
  } else {
    // Direction toward the sun in screen space.
    const c = cam(v, d);
    let dx = c[0];
    let dy = -c[1];
    const n = Math.hypot(dx, dy) || 1;
    dx /= n;
    dy /= n;
    const cx = v.dw / 2;
    const cy = v.dh / 2;
    const m = 40;
    const k = Math.min(Math.abs((cx - m) / (dx || 1e-9)), Math.abs((cy - m) / (dy || 1e-9)));
    const x = cx + dx * k;
    const y = cy + dy * k;
    const ang = Math.atan2(dy, dx);
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(ang) * 14, y + Math.sin(ang) * 14);
    ctx.lineTo(x + Math.cos(ang + 2.4) * 11, y + Math.sin(ang + 2.4) * 11);
    ctx.lineTo(x + Math.cos(ang - 2.4) * 11, y + Math.sin(ang - 2.4) * 11);
    ctx.closePath();
    ctx.strokeStyle = HALO;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
    labels.add({ text: up ? 'sun' : 'sun (below horizon)', size: 11, weight: 700, color, alpha: up ? 1 : 0.8, pill: false, priority: 95, at: [[x - Math.cos(ang) * 22, y - Math.sin(ang) * 22]] });
  }
  ctx.restore();
}

/** Where the camera sees the sun: a ring that fits around the sun marker. */
export function drawSeenSun(ctx: CanvasRenderingContext2D, v: View, dir: Vec3): void {
  const p = displayPoint(v, dir);
  if (!p) return;
  ctx.save();
  ctx.beginPath();
  ctx.arc(p[0], p[1], 36, 0, Math.PI * 2);
  // Dark edges, so the white ring shows against the bright sun and sky.
  ctx.strokeStyle = 'rgba(0,0,0,0.85)';
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();
}
