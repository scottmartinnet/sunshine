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

// Dark outlines instead of shadowBlur: blurred shadows on a full-screen canvas, every frame,
// cost far more than drawing each line twice.

/** Stroke the current path with a dark outline under it. */
function haloStroke(ctx: CanvasRenderingContext2D, color: string, width: number): void {
  ctx.strokeStyle = HALO;
  ctx.lineWidth = width + 2.5;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function haloText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number): void {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = HALO;
  ctx.lineWidth = 3;
  ctx.strokeText(text, x, y);
  ctx.fillText(text, x, y);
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
        let a = prev;
        let b = c;
        if (!pIn) a = clip(prev, c);
        if (!cIn) b = clip(prev, c);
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

export interface PathStyle {
  color: string;
  width: number;
  dash?: number[];
  hours?: boolean;
  label?: string;
  /** Where along the visible part of the path to put the label, 0–1 (default: the highest point). */
  labelAt?: number;
}

/** A sun path: the part above the horizon, with optional hour ticks and a label. */
export function drawPath(ctx: CanvasRenderingContext2D, v: View, pts: PathPoint[], s: PathStyle): void {
  ctx.save();
  ctx.fillStyle = s.color;
  ctx.lineJoin = 'round';
  ctx.setLineDash(s.dash ?? []);

  // Split into runs above the horizon.
  let run: Vec3[] = [];
  const runs: Vec3[][] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.alt >= -0.8) {
      if (!run.length && i > 0) run.push(horizonCross(pts[i - 1], p));
      run.push(dirFromAzAlt(p.az, p.alt));
    } else if (run.length) {
      run.push(horizonCross(pts[i - 1], p));
      runs.push(run);
      run = [];
    }
  }
  if (run.length) runs.push(run);
  ctx.beginPath();
  for (const r of runs) polyline(ctx, v, r);
  haloStroke(ctx, s.color, s.width);

  ctx.setLineDash([]);
  if (s.hours) {
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const p of pts) {
      if (p.hour === null || p.alt < 0) continue;
      const q = displayPoint(v, dirFromAzAlt(p.az, p.alt));
      if (!q) continue;
      ctx.beginPath();
      ctx.arc(q[0], q[1], s.width + 1.5, 0, Math.PI * 2);
      ctx.strokeStyle = HALO;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fill();
      haloText(ctx, String(p.hour), q[0], q[1] - 9);
    }
  }
  if (s.label) {
    const visible: { q: [number, number]; alt: number }[] = [];
    for (const p of pts) {
      if (p.alt < 0) continue;
      const q = displayPoint(v, dirFromAzAlt(p.az, p.alt));
      if (q && q[0] > 30 && q[0] < v.dw - 30 && q[1] > 30 && q[1] < v.dh - 30) visible.push({ q, alt: p.alt });
    }
    if (visible.length) {
      let best = visible[0];
      if (s.labelAt === undefined) {
        for (const p of visible) if (p.alt > best.alt) best = p;
      } else {
        best = visible[Math.min(visible.length - 1, Math.floor(s.labelAt * visible.length))];
      }
      ctx.font = '700 13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      haloText(ctx, s.label, best.q[0], best.q[1] - 12);
    }
  }
  ctx.restore();
}

function horizonCross(a: PathPoint, b: PathPoint): Vec3 {
  const t = (-0.8 - a.alt) / (b.alt - a.alt);
  let daz = b.az - a.az;
  if (daz > 180) daz -= 360;
  if (daz < -180) daz += 360;
  return dirFromAzAlt(a.az + daz * t, -0.8);
}

/** Horizon line with compass ticks and labels (true north). */
export function drawCompass(ctx: CanvasRenderingContext2D, v: View): void {
  ctx.save();
  const line = 'rgba(255,255,255,0.6)';
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  const ring: Vec3[] = [];
  for (let az = 0; az <= 360; az += 2) ring.push(dirFromAzAlt(az, 0));
  ctx.beginPath();
  polyline(ctx, v, ring);
  // Ticks go into the same path, so the whole compass is two strokes.
  const labels: { text: string; x: number; y: number; name: boolean }[] = [];

  const names: Record<number, string> = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
  ctx.textAlign = 'center';
  for (let az = 0; az < 360; az += 10) {
    const a = displayPoint(v, dirFromAzAlt(az, 0));
    const b = displayPoint(v, dirFromAzAlt(az, az % 30 === 0 ? 2 : 1));
    if (!a || !b) continue;
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    const name = names[az];
    if (name || az % 30 === 0) labels.push({ text: name ?? String(az), x: a[0], y: a[1] + (name ? 20 : 16), name: !!name });
  }
  haloStroke(ctx, line, 1.5);
  for (const l of labels) {
    ctx.font = l.name ? '700 15px system-ui, sans-serif' : '11px system-ui, sans-serif';
    haloText(ctx, l.text, l.x, l.y);
  }
  ctx.restore();
}

/** The sun marker, or an arrow at the screen edge pointing toward it. */
export function drawSun(ctx: CanvasRenderingContext2D, v: View, az: number, alt: number, locked: boolean): void {
  const d = dirFromAzAlt(az, alt);
  const p = displayPoint(v, d);
  ctx.save();
  const inside = p && p[0] >= 0 && p[0] <= v.dw && p[1] >= 0 && p[1] <= v.dh;
  if (p && inside) {
    ctx.beginPath();
    ctx.arc(p[0], p[1], 16, 0, Math.PI * 2);
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      ctx.moveTo(p[0] + Math.cos(a) * 21, p[1] + Math.sin(a) * 21);
      ctx.lineTo(p[0] + Math.cos(a) * 28, p[1] + Math.sin(a) * 28);
    }
    ctx.lineCap = 'round';
    haloStroke(ctx, locked ? '#6dff8a' : '#ffd23f', 3);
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
    const m = 36;
    const k = Math.min(Math.abs((cx - m) / (dx || 1e-9)), Math.abs((cy - m) / (dy || 1e-9)));
    const x = cx + dx * k;
    const y = cy + dy * k;
    const ang = Math.atan2(dy, dx);
    ctx.fillStyle = '#ffd23f';
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(ang) * 16, y + Math.sin(ang) * 16);
    ctx.lineTo(x + Math.cos(ang + 2.5) * 12, y + Math.sin(ang + 2.5) * 12);
    ctx.lineTo(x + Math.cos(ang - 2.5) * 12, y + Math.sin(ang - 2.5) * 12);
    ctx.closePath();
    ctx.strokeStyle = HALO;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fill();
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    haloText(ctx, 'sun', x - Math.cos(ang) * 14, y - Math.sin(ang) * 14 + 4);
  }
  ctx.restore();
}
