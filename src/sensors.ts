import geomagnetism from 'geomagnetism';
import { DEG, Quat, Vec3, angleBetween, axisAngle, azAltFromDir, fromDeviceEuler, mul, rotate, slerp } from './quat';
import type { Place } from './astro';

export type OrientationKind = 'absolute' | 'ios-compass' | 'drag' | 'none';

/**
 * Device orientation relative to true north, as the quaternion mapping screen
 * coordinates to world ENU. Hides the iOS / Android differences.
 */
export class Orientation {
  kind: OrientationKind = 'none';
  /** Device → magnetic-north world. */
  private deviceQ: Quat | null = null;
  private iosOffset: { s: number; c: number } | null = null;
  private declination = 0; // degrees, east positive
  private drag = { az: 180, el: 20 };
  private history: { t: number; q: Quat }[] = [];
  /** Device → arbitrary-yaw frame from the gyroscope alone (no compass), for measuring turns. */
  private relQ: Quat | null = null;
  private relHistory: { t: number; q: Quat }[] = [];
  private listeners: (() => void)[] = [];
  /** The latest raw event of each kind, for diagnostics. */
  private lastEvents: Record<string, object> = {};

  private record(type: string, e: DeviceOrientationEvent): void {
    const ev = e as DeviceOrientationEvent & { webkitCompassHeading?: number; webkitCompassAccuracy?: number };
    this.lastEvents[type] = {
      t: performance.now(),
      alpha: e.alpha,
      beta: e.beta,
      gamma: e.gamma,
      absolute: e.absolute,
      webkitCompassHeading: ev.webkitCompassHeading,
      webkitCompassAccuracy: ev.webkitCompassAccuracy,
    };
  }

  /** Internals for a diagnostics file. */
  snapshot(): object {
    return {
      kind: this.kind,
      deviceQ: this.deviceQ,
      iosOffsetDeg: this.iosOffset ? Math.atan2(this.iosOffset.s, this.iosOffset.c) / DEG : null,
      declination: this.declination,
      screenAngle: screenAngle(),
      screenQ: this.screenQ(),
      relQ: this.relQ,
      angularSpeed: this.angularSpeed(),
      drag: this.drag,
      now: performance.now(),
      lastEvents: this.lastEvents,
    };
  }

  /** Must be called from a user gesture on iOS. */
  async requestPermission(): Promise<boolean> {
    const DOE = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    if (DOE && typeof DOE.requestPermission === 'function') {
      try {
        return (await DOE.requestPermission()) === 'granted';
      } catch {
        return false;
      }
    }
    return 'DeviceOrientationEvent' in window;
  }

  /** True where motion access must be requested from a tap (iOS). */
  needsTap(): boolean {
    const DOE = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    return !!DOE && typeof DOE.requestPermission === 'function';
  }

  private listening = false;

  start(): void {
    if (this.listening) return;
    this.listening = true;
    const onAbs = (e: DeviceOrientationEvent) => {
      this.record('deviceorientationabsolute', e);
      if (e.alpha == null || e.beta == null || e.gamma == null) return;
      this.kind = 'absolute';
      this.update(fromDeviceEuler(e.alpha, e.beta, e.gamma));
    };
    const onRel = (e: DeviceOrientationEvent) => {
      this.record('deviceorientation', e);
      if (e.alpha == null || e.beta == null || e.gamma == null) return;
      // Android Chrome's plain event and iOS's are gyroscope-based (arbitrary yaw).
      if (!e.absolute) this.updateRel(fromDeviceEuler(e.alpha, e.beta, e.gamma));
      const ev = e as DeviceOrientationEvent & { webkitCompassHeading?: number; webkitCompassAccuracy?: number };
      if (typeof ev.webkitCompassHeading === 'number') {
        // iOS: alpha is relative to an arbitrary start; webkitCompassHeading gives magnetic heading.
        const rel = fromDeviceEuler(e.alpha, e.beta, e.gamma);
        if ((ev.webkitCompassAccuracy ?? 0) >= 0) this.updateIosOffset(rel, ev.webkitCompassHeading);
        if (!this.iosOffset) return;
        this.kind = 'ios-compass';
        const theta = Math.atan2(this.iosOffset.s, this.iosOffset.c);
        this.update(mul(axisAngle([0, 0, 1], theta), rel));
      } else if (e.absolute && this.kind !== 'absolute') {
        this.kind = 'absolute';
        this.update(fromDeviceEuler(e.alpha, e.beta, e.gamma));
      }
    };
    window.addEventListener('deviceorientationabsolute' as 'deviceorientation', onAbs as EventListener);
    window.addEventListener('deviceorientation', onRel);
  }

  /** Fallback when there is no sensor: drag to look around. */
  /** Set while the view is frozen, so dragging zooms the picture instead of turning the view. */
  dragPaused = false;

  /** No sensor: show a default view (looking south, a little up) that dragging then moves. */
  useDrag(): void {
    if (this.kind !== 'none') return;
    this.kind = 'drag';
    this.emit();
  }

  enableDrag(el: HTMLElement): void {
    let last: { x: number; y: number } | null = null;
    el.addEventListener('pointerdown', (e) => {
      if (this.dragPaused || (this.kind !== 'none' && this.kind !== 'drag')) return;
      last = { x: e.clientX, y: e.clientY };
    });
    window.addEventListener('pointerup', () => (last = null));
    window.addEventListener('pointermove', (e) => {
      if (!last || (this.kind !== 'none' && this.kind !== 'drag')) return;
      this.kind = 'drag';
      const k = 0.15;
      this.drag.az = (this.drag.az - (e.clientX - last.x) * k + 360) % 360;
      this.drag.el = Math.max(-80, Math.min(85, this.drag.el + (e.clientY - last.y) * k));
      last = { x: e.clientX, y: e.clientY };
      this.emit();
    });
  }

  setPlace(p: Place): void {
    try {
      this.declination = geomagnetism.model(new Date(), { allowOutOfBoundsModel: true }).point([p.lat, p.lon]).decl;
    } catch {
      this.declination = 0;
    }
  }

  get declinationDeg(): number {
    return this.declination;
  }

  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  /** Screen → true-north world, or null if unknown. */
  screenQ(): Quat | null {
    if (this.kind === 'drag' || this.kind === 'none') {
      if (this.kind === 'none') return null;
      return mul(axisAngle([0, 0, 1], -this.drag.az * DEG), axisAngle([1, 0, 0], (90 + this.drag.el) * DEG));
    }
    if (!this.deviceQ) return null;
    const trueQ = mul(axisAngle([0, 0, 1], -this.declination * DEG), this.deviceQ);
    return mul(trueQ, axisAngle([0, 0, 1], -screenAngle() * DEG));
  }

  /** Screen orientation from the gyroscope alone (arbitrary yaw), or null. Falls back to the absolute one. */
  relativeScreenQ(): Quat | null {
    const q = this.relQ ?? this.deviceQ;
    return q ? mul(q, axisAngle([0, 0, 1], -screenAngle() * DEG)) : null;
  }

  /** Rotation speed of the gyroscope orientation, degrees per second. */
  relativeSpeed(): number {
    return speedOf(this.relQ ? this.relHistory : this.history);
  }

  /** Rotation speed over the last ~150 ms, degrees per second. */
  angularSpeed(): number {
    return speedOf(this.history);
  }

  private updateRel(q: Quat): void {
    this.relQ = q;
    const t = performance.now();
    this.relHistory.push({ t, q });
    while (this.relHistory.length > 2 && t - this.relHistory[0].t > 500) this.relHistory.shift();
  }

  private update(q: Quat): void {
    this.deviceQ = this.deviceQ ? slerp(this.deviceQ, q, 0.5) : q;
    const t = performance.now();
    this.history.push({ t, q: this.deviceQ });
    while (this.history.length > 2 && t - this.history[0].t > 500) this.history.shift();
    this.emit();
  }

  private updateIosOffset(rel: Quat, heading: number): void {
    // The vector iOS reports heading for: the camera direction when held up, the device top when flat.
    const cam = rotate(rel, [0, 0, -1]);
    const v: Vec3 = Math.abs(cam[2]) < 0.75 ? cam : rotate(rel, [0, 1, 0]);
    if (Math.hypot(v[0], v[1]) < 0.3) return;
    const azRel = azAltFromDir(v).az;
    const theta = (azRel - heading) * DEG;
    const k = this.iosOffset ? 0.05 : 1;
    const prev = this.iosOffset ?? { s: 0, c: 0 };
    this.iosOffset = { s: prev.s + (Math.sin(theta) - prev.s) * k, c: prev.c + (Math.cos(theta) - prev.c) * k };
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

function speedOf(h: { t: number; q: Quat }[]): number {
  if (h.length < 2) return 0;
  const now = h[h.length - 1];
  let old = h[0];
  for (const s of h) if (now.t - s.t <= 150) { old = s; break; }
  const dt = (now.t - old.t) / 1000;
  return dt > 0 ? angleBetween(old.q, now.q) / DEG / dt : 0;
}

export function screenAngle(): number {
  const so = screen.orientation;
  if (so && typeof so.angle === 'number') return so.angle;
  const wo = (window as unknown as { orientation?: number }).orientation;
  return typeof wo === 'number' ? wo : 0;
}

export interface Fix extends Place {
  accuracy: number | null;
  altKnown: boolean;
  source: 'gps' | 'saved';
}

const PLACE_KEY = 'sunshine.place';

export function savedPlace(): Fix | null {
  try {
    const p = JSON.parse(localStorage.getItem(PLACE_KEY) ?? 'null');
    // Only a last-known GPS fix (older versions could save a typed-in location: ignore those).
    if (p && typeof p.lat === 'number' && typeof p.lon === 'number' && p.source !== 'manual') {
      return { lat: p.lat, lon: p.lon, alt: p.alt ?? 0, accuracy: null, altKnown: !!p.altKnown, source: 'saved' };
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function savePlace(f: Fix): void {
  localStorage.setItem(PLACE_KEY, JSON.stringify({ lat: f.lat, lon: f.lon, alt: f.alt, altKnown: f.altKnown, source: f.source }));
}

export function watchLocation(onFix: (f: Fix) => void, onError: (msg: string) => void): void {
  if (!('geolocation' in navigator)) {
    onError('Location is not available in this browser.');
    return;
  }
  navigator.geolocation.watchPosition(
    (pos) => {
      const c = pos.coords;
      onFix({
        lat: c.latitude,
        lon: c.longitude,
        alt: c.altitude ?? 0,
        altKnown: c.altitude != null,
        accuracy: c.accuracy,
        source: 'gps',
      });
    },
    (err) => onError(err.code === err.PERMISSION_DENIED ? 'Location permission denied.' : 'Location unavailable.'),
    { enableHighAccuracy: true, maximumAge: 30000, timeout: 30000 },
  );
}
