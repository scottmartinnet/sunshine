import { DEG, Quat, Vec3, axisAngle, conj, mul, rotate } from './quat';

/**
 * Pinhole model of the rear camera.
 *
 * `screenQ` maps screen coordinates (x right, y up, z out of the screen toward the
 * viewer) to world ENU; the camera looks along screen −z. Corrections from sun lock:
 * `yaw` rotates about world up (fixes compass heading), `pitch` rotates about the
 * screen x axis (fixes tilt bias). `fov` is the field of view across the video frame's
 * long side, in degrees.
 */
export interface Correction {
  yaw: number; // radians
  pitch: number; // radians
}

export interface Frame {
  w: number; // video frame size in pixels
  h: number;
}

export function correctedQ(screenQ: Quat, c: Correction): Quat {
  return mul(mul(axisAngle([0, 0, 1], c.yaw), screenQ), axisAngle([1, 0, 0], c.pitch));
}

export function focalPx(frame: Frame, fovDeg: number): number {
  return Math.max(frame.w, frame.h) / 2 / Math.tan((fovDeg * DEG) / 2);
}

/** World direction → camera coordinates (camera looks along −z). */
export function toCamera(q: Quat, dir: Vec3): Vec3 {
  return rotate(conj(q), dir);
}

/** Camera coordinates → video pixel, or null if behind the camera. */
export function cameraToPixel(c: Vec3, frame: Frame, f: number): [number, number] | null {
  if (c[2] >= -1e-6) return null;
  return [frame.w / 2 + (f * c[0]) / -c[2], frame.h / 2 - (f * c[1]) / -c[2]];
}

export function project(q: Quat, dir: Vec3, frame: Frame, fovDeg: number): [number, number] | null {
  return cameraToPixel(toCamera(q, dir), frame, focalPx(frame, fovDeg));
}

/** Video pixel → world direction. */
export function unproject(q: Quat, px: [number, number], frame: Frame, fovDeg: number): Vec3 {
  const f = focalPx(frame, fovDeg);
  const c: Vec3 = [(px[0] - frame.w / 2) / f, -(px[1] - frame.h / 2) / f, -1];
  const n = Math.hypot(c[0], c[1], c[2]);
  return rotate(q, [c[0] / n, c[1] / n, c[2] / n]);
}

/** Where the camera points: world direction of screen −z. */
export function viewDir(q: Quat): Vec3 {
  return rotate(q, [0, 0, -1]);
}

/**
 * Maps video pixels to display pixels for a video shown with `object-fit: cover`.
 */
export interface Cover {
  scale: number;
  ox: number;
  oy: number;
}

export function coverFit(frame: Frame, dw: number, dh: number): Cover {
  const scale = Math.max(dw / frame.w, dh / frame.h);
  return { scale, ox: (dw - frame.w * scale) / 2, oy: (dh - frame.h * scale) / 2 };
}
