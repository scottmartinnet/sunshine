import { DEG, Quat, Vec3, dirFromAzAlt, rotate, conj } from './quat';
import { Cover, Frame, focalPx } from './camera-model';
import { PathPoint, RISE_SET_ALT, lerpAz } from './astro';

export interface View {
  q: Quat; // corrected screen → world
  frame: Frame; // video frame (or a virtual frame when there is no camera)
  fov: number;
  cover: Cover;
  dw: number; // display size, CSS pixels
  dh: number;
}

export const COLORS = { main: '#ffd23f', june: '#ff9d5c', december: '#8fd0ff', a: '#ff6ad5', b: '#5fffe0' };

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

/** A label fixed to a direction in the world. */
interface Label {
  key: string; // names the label from one layout to the next
  text: string;
  size: number;
  weight: number;
  color: string;
  alpha?: number;
  pill?: boolean;
  priority: number;
  dir: Vec3;
  /** Candidate centre positions, best first, in display pixels from where `dir` is drawn. */
  at: [number, number][];
}

/** Something labels keep clear of: a box in display pixels around a direction. */
interface Obstacle {
  dir: Vec3;
  box: Box;
}

interface Placed {
  label: Label;
  at: [number, number];
  w: number;
  h: number;
}

export interface PathLayer {
  pts: PathPoint[];
  style: PathStyle;
}

const GRAZE = 6; // pixels a placed label may be overlapped by before it moves

/**
 * Places every label on the whole sphere at once, whatever part is in view, so labels stay
 * still beside their marks as the view moves. The layout is redone only when what it
 * depends on changes (the paths, the scale, or the sun having moved on), and then labels
 * keep their spots where they can.
 */
export class LabelLayout {
  private key = '';
  private placed: Placed[] = [];
  private spots = new Map<string, number>(); // which candidate each label uses

  update(ctx: CanvasRenderingContext2D, v: View, layers: PathLayer[], sun: { az: number; alt: number }): void {
    const f = focalPx(v.frame, v.fov) * v.cover.scale;
    const key = [
      Math.round(Math.log(f) / 0.05),
      Math.round(sun.az * 4),
      Math.round(sun.alt * 4),
      ...layers.map(({ pts, style }) => {
        const mid = pts[pts.length >> 1];
        return `${style.color} ${style.hourPriority} ${pts[0].t.getTime()} ${pts[0].az.toFixed(2)} ${mid.az.toFixed(2)} ${mid.alt.toFixed(2)}`;
      }),
    ].join('|');
    if (key === this.key) return;
    this.key = key;

    const labels = compassLabels(f);
    const obstacles: Obstacle[] = [{ dir: dirFromAzAlt(sun.az, sun.alt), box: around(27, 27) }];
    for (const l of layers) pathLabels(l, labels, obstacles);
    this.place(ctx, f, labels, obstacles);
  }

  private place(ctx: CanvasRenderingContext2D, f: number, labels: Label[], obstacles: Obstacle[]): void {
    const taken = obstacles.slice();
    const spots = new Map<string, number>();
    this.placed = [];
    for (const label of labels.sort((a, b) => b.priority - a.priority)) {
      ctx.font = fontOf(label);
      const w = ctx.measureText(label.text).width + (label.pill ? 14 : 4);
      const h = label.size + (label.pill ? 8 : 2);
      // What is nearby, as seen with the phone upright and pointed at this label.
      const near: Box[] = [];
      const toLocal = localView(label.dir, f);
      for (const o of taken) {
        const p = toLocal(o.dir);
        if (p) near.push({ x0: p[0] + o.box.x0, y0: p[1] + o.box.y0, x1: p[0] + o.box.x1, y1: p[1] + o.box.y1 });
      }
      const kept = this.spots.get(label.key);
      for (const i of kept === undefined ? label.at.keys() : [kept, ...label.at.keys()]) {
        const [x, y] = label.at[i];
        const box = { x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2 };
        if (near.some((o) => overlaps(box, o, i === kept ? GRAZE : 0))) continue;
        taken.push({ dir: label.dir, box });
        spots.set(label.key, i);
        this.placed.push({ label, at: [x, y], w, h });
        break;
      }
    }
    this.spots = spots;
  }

  /** Draw the labels in view. They slide under `panels` and off the screen edges. */
  draw(ctx: CanvasRenderingContext2D, v: View, panels: Box[]): void {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, v.dw, v.dh);
    for (const b of panels) ctx.rect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
    ctx.clip('evenodd');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    // Most important last, on top.
    for (let i = this.placed.length - 1; i >= 0; i--) {
      const { label, at, w, h } = this.placed[i];
      const p = displayPoint(v, label.dir);
      if (!p) continue;
      const x = p[0] + at[0];
      const y = p[1] + at[1];
      if (x + w / 2 < -2 || x - w / 2 > v.dw + 2 || y + h / 2 < -2 || y - h / 2 > v.dh + 2) continue;
      ctx.globalAlpha = label.alpha ?? 1;
      ctx.font = fontOf(label);
      if (label.pill) {
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        roundRect(ctx, x - w / 2, y - h / 2, w, h, h / 2);
        ctx.fill();
        ctx.strokeStyle = label.color;
        ctx.lineWidth = 1.25;
        ctx.stroke();
        ctx.fillStyle = label.color;
        ctx.fillText(label.text, x, y + 0.5);
      } else {
        haloText(ctx, label.text, x, y, label.color);
      }
    }
    ctx.restore();
  }
}

function fontOf(l: { weight: number; size: number }): string {
  return `${l.weight} ${l.size}px ${FONT}`;
}

function haloText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
  ctx.strokeStyle = HALO;
  ctx.lineWidth = 3;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

/** Projection for an upright camera pointed at `dir`: pixels right and down of it, or null if far away. */
function localView(dir: Vec3, f: number): (d: Vec3) => [number, number] | null {
  const n = Math.hypot(dir[0], dir[1]) || 1;
  const right: Vec3 = [dir[1] / n, -dir[0] / n, 0];
  const up: Vec3 = [right[1] * dir[2], -right[0] * dir[2], right[0] * dir[1] - right[1] * dir[0]];
  return (d) => {
    const z = d[0] * dir[0] + d[1] * dir[1] + d[2] * dir[2];
    if (z < 0.7) return null;
    return [(f * (d[0] * right[0] + d[1] * right[1])) / z, (-f * (d[0] * up[0] + d[1] * up[1] + d[2] * up[2])) / z];
  };
}

function around(rx: number, ry: number): Box {
  return { x0: -rx, y0: -ry, x1: rx, y1: ry };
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
  /** Label priority for this path's hour numbers (higher wins when they collide). */
  hourPriority?: number;
}

/** Opacity of the part of a path below the horizon (night). */
const NIGHT = 0.4;

/**
 * A sun path over the full 24 hours: solid above the horizon, faded below it, with
 * a tick at sunrise and sunset and a dot on each whole hour. Their labels are LabelLayout's.
 */
export function drawPath(ctx: CanvasRenderingContext2D, v: View, pts: PathPoint[], s: PathStyle): void {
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
    if (i > 0 && pts[i - 1].alt >= RISE_SET_ALT !== p.alt >= RISE_SET_ALT) {
      const x = dirFromAzAlt(crossing(pts[i - 1], p).az, RISE_SET_ALT);
      run.push(x);
      (pts[i - 1].alt >= RISE_SET_ALT ? day : night).push(run);
      run = [x];
    }
    run.push(dirFromAzAlt(p.az, p.alt));
  }
  if (run.length > 1) (pts[pts.length - 1].alt >= RISE_SET_ALT ? day : night).push(run);

  ctx.globalAlpha = NIGHT;
  ctx.beginPath();
  for (const r of night) polyline(ctx, v, r);
  haloStroke(ctx, s.color, s.width);
  ctx.globalAlpha = 1;
  ctx.beginPath();
  for (const r of day) polyline(ctx, v, r);
  haloStroke(ctx, s.color, s.width);
  ctx.setLineDash([]);

  for (const c of horizonCrossings(pts)) {
    const q = displayPoint(v, dirFromAzAlt(c.az, RISE_SET_ALT));
    if (!q || q[0] < -20 || q[0] > v.dw + 20 || q[1] < -20 || q[1] > v.dh + 20) continue;
    // A short upright tick on the horizon.
    ctx.beginPath();
    ctx.moveTo(q[0], q[1] - 7);
    ctx.lineTo(q[0], q[1] + 7);
    haloStroke(ctx, s.color, 2);
  }

  const r = dotRadius(s);
  for (const up of [false, true]) {
    ctx.beginPath();
    for (const p of pts) {
      if (!isHourMark(p, pts) || (p.alt >= RISE_SET_ALT) !== up) continue;
      const q = displayPoint(v, dirFromAzAlt(p.az, p.alt));
      if (!q || q[0] < -20 || q[0] > v.dw + 20 || q[1] < -20 || q[1] > v.dh + 20) continue;
      ctx.moveTo(q[0] + r, q[1]);
      ctx.arc(q[0], q[1], r, 0, Math.PI * 2);
    }
    ctx.globalAlpha = up ? 1 : NIGHT + 0.15;
    ctx.strokeStyle = HALO;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = s.color;
    ctx.fill();
  }
  ctx.restore();
}

function dotRadius(s: PathStyle): number {
  return s.width + 1.5;
}

/** On a whole hour, leaving out the closing midnight. */
function isHourMark(p: PathPoint, pts: PathPoint[]): boolean {
  return p.hour !== null && !(p.t.getHours() === 0 && p.t.getDate() !== pts[0].t.getDate());
}

/** The labels of one path (sunrise and sunset times, hour numbers) and the marks they keep clear of. */
function pathLabels({ pts, style: s }: PathLayer, labels: Label[], obstacles: Obstacle[]): void {
  for (const c of horizonCrossings(pts)) {
    const dir = dirFromAzAlt(c.az, RISE_SET_ALT);
    obstacles.push({ dir, box: around(3, 8) });
    labels.push({
      key: `${s.color} ${c.rising ? 'rise' : 'set'}`,
      text: fmtTime(c.t),
      size: 13,
      weight: 700,
      color: s.color,
      pill: true,
      // Above every hour number (they can be read off the line).
      priority: 80 + (s.hourPriority ?? 50) / 10,
      dir,
      at: [[0, 20], [0, -20], [44, 18], [-44, 18], [0, 38], [44, -18], [-44, -18], [0, -38]],
    });
  }
  const r = dotRadius(s) + 1;
  pts.forEach((p, i) => {
    if (!isHourMark(p, pts)) return;
    const up = p.alt >= RISE_SET_ALT;
    const dir = dirFromAzAlt(p.az, p.alt);
    obstacles.push({ dir, box: around(r, r) });
    labels.push({
      key: `${s.color} ${i}`,
      text: String(p.hour),
      size: 16,
      weight: 700,
      color: s.color,
      alpha: up ? 1 : 0.7,
      priority: (s.hourPriority ?? 50) - (up ? 0 : 5),
      dir,
      at: [[0, -16], [0, 17]],
    });
  });
}

const timeFmt = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** Local clock time to the nearest minute, 24-hour, like the hour marks. */
export function fmtTime(t: Date): string {
  return timeFmt.format(new Date(Math.round(t.getTime() / 60000) * 60000));
}

/** Where and when the path between two points crosses the horizon. */
function crossing(a: PathPoint, b: PathPoint): { t: Date; az: number; rising: boolean } {
  const f = (RISE_SET_ALT - a.alt) / (b.alt - a.alt);
  return { t: new Date(a.t.getTime() + (b.t.getTime() - a.t.getTime()) * f), az: lerpAz(a.az, b.az, f), rising: b.alt > a.alt };
}

/** Where and when a path crosses the horizon: sunrise (rising) and sunset, by interpolation. */
export function horizonCrossings(pts: PathPoint[]): { t: Date; az: number; rising: boolean }[] {
  const out = [];
  for (let i = 1; i < pts.length; i++) {
    if (pts[i - 1].alt >= RISE_SET_ALT !== pts[i].alt >= RISE_SET_ALT) out.push(crossing(pts[i - 1], pts[i]));
  }
  return out;
}

const COMPASS: Record<number, string> = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };

/** Compass tick length, degrees. */
function tickLength(az: number): number {
  return az % 45 === 0 ? 2.2 : az % 15 === 0 ? 1.3 : 0.6;
}

function compassLabels(f: number): Label[] {
  const out: Label[] = [];
  for (let az = 0; az < 360; az += 15) {
    const base = { key: `az ${az}`, dir: dirFromAzAlt(az, 0) };
    const name = COMPASS[az];
    if (name) out.push({ ...base, text: name, size: 15, weight: 700, color: '#fff', priority: 60, at: [[0, 15], [0, -f * Math.tan(tickLength(az) * DEG) - 12]] });
    else out.push({ ...base, text: `${az}°`, size: 10, weight: 500, color: 'rgba(255,255,255,0.85)', priority: 20, at: [[0, 12]] });
  }
  return out;
}

/** Horizon line with compass ticks (true north). */
export function drawCompass(ctx: CanvasRenderingContext2D, v: View): void {
  ctx.save();
  ctx.lineCap = 'round';
  const ring: Vec3[] = [];
  for (let az = 0; az <= 360; az += 2) ring.push(dirFromAzAlt(az, 0));
  ctx.beginPath();
  polyline(ctx, v, ring);
  for (let az = 0; az < 360; az += 5) {
    const a = displayPoint(v, dirFromAzAlt(az, 0));
    const b = displayPoint(v, dirFromAzAlt(az, tickLength(az)));
    if (!a || !b || a[0] < -10 || a[0] > v.dw + 10) continue;
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
  }
  haloStroke(ctx, 'rgba(255,255,255,0.7)', 1.25);
  ctx.restore();
}

/** The sun marker, or an arrow at the screen edge pointing toward it once it has left the screen. */
export function drawSun(ctx: CanvasRenderingContext2D, v: View, az: number, alt: number): void {
  const d = dirFromAzAlt(az, alt);
  const p = displayPoint(v, d);
  const color = '#ffd23f';
  const up = alt >= RISE_SET_ALT;
  ctx.save();
  ctx.globalAlpha = up ? 1 : 0.6;
  ctx.lineCap = 'round';
  const inside = p && p[0] >= -27 && p[0] <= v.dw + 27 && p[1] >= -27 && p[1] <= v.dh + 27;
  if (p && inside) {
    ctx.beginPath();
    ctx.arc(p[0], p[1], 14, 0, Math.PI * 2);
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 + Math.PI / 8;
      ctx.moveTo(p[0] + Math.cos(a) * 19, p[1] + Math.sin(a) * 19);
      ctx.lineTo(p[0] + Math.cos(a) * 25, p[1] + Math.sin(a) * 25);
    }
    haloStroke(ctx, color, 2.5);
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
    const text = up ? 'sun' : 'sun (below horizon)';
    ctx.font = `700 11px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const half = ctx.measureText(text).width / 2 + 6;
    haloText(ctx, text, Math.max(half, Math.min(v.dw - half, x - Math.cos(ang) * 22)), y - Math.sin(ang) * 22, color);
  }
  ctx.restore();
}

/** The time a dragged sun stands for, in a pill above it (below, near the top of the screen). */
export function drawSunTime(ctx: CanvasRenderingContext2D, v: View, az: number, alt: number, t: Date): void {
  const p = displayPoint(v, dirFromAzAlt(az, alt));
  if (!p) return;
  const text = fmtTime(t);
  ctx.save();
  ctx.font = `700 17px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const w = ctx.measureText(text).width + 22;
  const y = p[1] + (p[1] > 120 ? -52 : 52); // clear of the finger
  roundRect(ctx, p[0] - w / 2, y - 15, w, 30, 15);
  ctx.fillStyle = COLORS.main;
  ctx.fill();
  ctx.fillStyle = '#241a00';
  ctx.fillText(text, p[0], y + 0.5);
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
