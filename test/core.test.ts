import { describe, expect, it } from 'vitest';
import { declinationAt, declinationTable, declinationCrossings, daysWithin, solstices, sunPath, sunPosition, indexOfDay } from '../src/astro';
import { correctedQ, project, unproject, viewDir } from '../src/camera-model';
import { DEG, Quat, axisAngle, azAltFromDir, dirFromAzAlt, fromDeviceEuler, mul } from '../src/quat';
import { SunLock, detectSun } from '../src/sunlock';
import { horizonCrossings } from '../src/render';
import * as Astro from 'astronomy-engine';

declare const process: { env: Record<string, string | undefined> };

// Tests run with TZ=UTC (see package.json), so local days are UTC days.

describe('astro', () => {
  it('finds sunrise and sunset on a path within a minute of the standard times', () => {
    const place = { lat: 40.7, lon: -74, alt: 0 };
    const obs = new Astro.Observer(place.lat, place.lon, 0);
    for (const day of [{ y: 2026, m: 0, d: 15 }, { y: 2026, m: 5, d: 21 }, { y: 2026, m: 9, d: 3 }]) {
      const start = new Date(day.y, day.m, day.d);
      const xs = horizonCrossings(sunPath(place, day));
      const rise = xs.find((x) => x.rising)!;
      const set = xs.find((x) => !x.rising)!;
      const stdRise = Astro.SearchRiseSet(Astro.Body.Sun, obs, +1, start, 1)!.date;
      const stdSet = Astro.SearchRiseSet(Astro.Body.Sun, obs, -1, start, 1)!.date;
      expect(Math.abs(rise.t.getTime() - stdRise.getTime())).toBeLessThan(60000);
      expect(Math.abs(set.t.getTime() - stdSet.getTime())).toBeLessThan(60000);
    }
  });
  it('recovers the day\'s declination from any point on its sun path', () => {
    const place = { lat: 40, lon: -100, alt: 0 };
    const table = declinationTable(2026);
    for (const day of [{ y: 2026, m: 1, d: 10 }, { y: 2026, m: 5, d: 21 }, { y: 2026, m: 8, d: 23 }]) {
      const noonDec = table[indexOfDay(day)];
      for (const p of sunPath(place, day, 60).filter((p) => p.alt > 2)) {
        // The declination drifts up to ~0.2° within a day around the equinoxes.
        expect(Math.abs(declinationAt(place.lat, p.az, p.alt) - noonDec)).toBeLessThan(0.3);
      }
    }
  });
  it('puts the sun near the zenith at the equator at the March equinox, solar noon', () => {
    const s = sunPosition({ lat: 0, lon: 0, alt: 0 }, new Date(Date.UTC(2024, 2, 20, 12, 7)));
    expect(s.alt).toBeGreaterThan(89);
  });

  it('finds the 2025 solstices', () => {
    const s = solstices(2025);
    expect(Math.abs(s.june.getTime() - Date.UTC(2025, 5, 21, 2, 42))).toBeLessThan(5 * 60000);
    expect(Math.abs(s.december.getTime() - Date.UTC(2025, 11, 21, 15, 3))).toBeLessThan(5 * 60000);
  });

  it('samples a day with hour marks', () => {
    const pts = sunPath({ lat: 40, lon: -75, alt: 0 }, { y: 2025, m: 2, d: 1 });
    expect(pts.length).toBe(145);
    expect(pts.filter((p) => p.hour !== null).length).toBe(25);
  });

  it('handles daylight-saving changeover days', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      const place = { lat: 40.7, lon: -74, alt: 0 };
      const spring = sunPath(place, { y: 2026, m: 2, d: 8 });
      const springHours = spring.filter((p) => p.hour !== null).map((p) => p.hour);
      expect(spring.length).toBe(23 * 6 + 1);
      expect(springHours.slice(0, 4)).toEqual([0, 1, 3, 4]);
      const fall = sunPath(place, { y: 2026, m: 10, d: 1 });
      const fallHours = fall.filter((p) => p.hour !== null).map((p) => p.hour);
      expect(fall.length).toBe(25 * 6 + 1);
      expect(fallHours.slice(0, 4)).toEqual([0, 1, 1, 2]);
    } finally {
      process.env.TZ = tz;
    }
  });

  it('finds the two dates for a declination', () => {
    const table = declinationTable(2025);
    const [a, b] = declinationCrossings(table, 15); // about May 1 and Aug 12
    expect(Math.abs(a - indexOfDay({ y: 2025, m: 4, d: 1 }))).toBeLessThan(2);
    expect(Math.abs(b - indexOfDay({ y: 2025, m: 7, d: 12 }))).toBeLessThan(2);
    expect(declinationCrossings(table, Math.max(...table)).length).toBe(1);
  });

  it('finds date windows between two declinations', () => {
    const table = declinationTable(2025);
    const runs = daysWithin(table, -5, 10);
    expect(runs.length).toBe(2); // spring and autumn
    const winter = daysWithin(table, Math.min(...table), -20);
    expect(winter.length).toBe(1); // one run, across New Year
    expect(winter[0][0]).toBeGreaterThan(winter[0][1]);
  });
});

describe('orientation and projection', () => {
  it('maps a phone held upright facing north to a camera pointing north', () => {
    const q = fromDeviceEuler(0, 90, 0);
    const v = azAltFromDir(viewDir(q));
    expect(v.az % 360).toBeCloseTo(0, 5);
    expect(v.alt).toBeCloseTo(0, 5);
  });

  it('maps alpha = 90 (rotated counter-clockwise) to facing west', () => {
    const v = azAltFromDir(viewDir(fromDeviceEuler(90, 90, 0)));
    expect(v.az).toBeCloseTo(270, 5);
  });

  it('round-trips pixels through project and unproject', () => {
    const q = mul(axisAngle([0, 0, 1], -130 * DEG), axisAngle([1, 0, 0], 110 * DEG));
    const frame = { w: 1080, h: 1920 };
    const d = dirFromAzAlt(140, 25);
    const px = project(q, d, frame, 65)!;
    const back = unproject(q, px, frame, 65);
    expect(back[0]).toBeCloseTo(d[0], 6);
    expect(back[1]).toBeCloseTo(d[1], 6);
    expect(back[2]).toBeCloseTo(d[2], 6);
  });
});

describe('sun lock', () => {
  function disc(w: number, h: number, cx: number, cy: number, r: number, bg = 120): Uint8Array {
    const lum = new Uint8Array(w * h).fill(bg);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) lum[y * w + x] = 255;
    return lum;
  }

  it('finds a bright disc near the prediction', () => {
    const lum = disc(135, 240, 60, 100, 4);
    const b = detectSun(lum, 135, 240, [70, 110], 40, 20)!;
    expect(b.x).toBeCloseTo(60.5, 0);
    expect(b.y).toBeCloseTo(100.5, 0);
  });

  it('rejects a large saturated region', () => {
    const lum = disc(135, 240, 60, 100, 40);
    expect(detectSun(lum, 135, 240, [60, 100], 40, 10)).toBeNull();
  });

  it('rejects a frame with nothing saturated', () => {
    expect(detectSun(new Uint8Array(135 * 240).fill(200), 135, 240, [60, 100], 40, 10)).toBeNull();
  });

  it('recovers a compass error and the field of view from sightings', () => {
    const trueYaw = 12 * DEG;
    const truePitch = 1 * DEG;
    const trueFov = 70;
    const frame = { w: 1080, h: 1920 };
    const sun = dirFromAzAlt(200, 30);
    const lock = new SunLock(60);
    // Raw sensor orientations: the camera pointed near the sun at various offsets.
    let t = 0;
    for (let i = 0; i < 40; i++) {
      const az = 200 - 12 + (i % 8 - 4) * 4;
      const el = 30 + (Math.floor(i / 8) - 2) * 5;
      const raw: Quat = mul(axisAngle([0, 0, 1], -az * DEG), axisAngle([1, 0, 0], (90 + el) * DEG));
      const truth = correctedQ(raw, { yaw: trueYaw, pitch: truePitch });
      const px = project(truth, sun, frame, trueFov);
      if (!px) continue;
      lock.add(raw, sun, px, frame, (t += 100));
    }
    expect(lock.yaw / DEG).toBeCloseTo(12, 1);
    expect(lock.pitch / DEG).toBeCloseTo(1, 1);
    expect(lock.fov).toBeCloseTo(70, 0);
    expect(lock.fovSd).toBeLessThan(1.5);
  });

  it('keeps the field of view at its prior when the sun is only seen at the centre', () => {
    const frame = { w: 1080, h: 1920 };
    const sun = dirFromAzAlt(200, 30);
    const lock = new SunLock(65);
    const raw: Quat = mul(axisAngle([0, 0, 1], -190 * DEG), axisAngle([1, 0, 0], 120 * DEG));
    const truth = correctedQ(raw, { yaw: -10 * DEG, pitch: 0 });
    // Aim so the sun lands at the centre in the true orientation.
    const px = project(truth, sun, frame, 65)!;
    for (let i = 0; i < 10; i++) lock.add(raw, sun, px, frame, i * 100);
    expect(lock.fov).toBeCloseTo(65, 0);
    expect(lock.fovSd).toBeGreaterThan(3);
  });
});
