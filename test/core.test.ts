import { describe, expect, it } from 'vitest';
import { dayFacts, declinationAt, declinationTable, declinationCrossings, daysWithin, solstices, sunPath, sunPosition, indexOfDay, yearOfSun } from '../src/astro';
import { correctedQ, project, unproject, viewDir } from '../src/camera-model';
import { DEG, Quat, Vec3, axisAngle, azAltFromDir, conj, dirFromAzAlt, fromDeviceEuler, mul, rotate } from '../src/quat';
import { timeAt } from '../src/sundrag';
import { SunLock, findBrightest } from '../src/sunlock';
import { displayPoint, horizonCrossings } from '../src/render';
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
  it('gives the times and daylight of a day', () => {
    const place = { lat: 51.4779, lon: 0, alt: 0 };
    const obs = new Astro.Observer(place.lat, place.lon, 0);
    const day = { y: 2026, m: 2, d: 10 };
    const start = new Date(2026, 2, 10);
    const f = dayFacts(place, day);
    const rise = Astro.SearchRiseSet(Astro.Body.Sun, obs, +1, start, 1)!.date.getTime();
    const set = Astro.SearchRiseSet(Astro.Body.Sun, obs, -1, start, 1)!.date.getTime();
    expect(Math.abs(f.daylight - (set - rise))).toBeLessThan(60000);
    expect(f.dawn!.getTime()).toBeLessThan(rise);
    expect(f.dusk!.getTime()).toBeGreaterThan(set);
    expect(Math.abs(f.noon.getTime() - Date.UTC(2026, 2, 10, 12, 10))).toBeLessThan(2 * 60000);
    expect(sunPosition(place, f.noon).az).toBeCloseTo(180, 0);
    // Days lengthen by almost 4 minutes in London in March.
    expect((f.daylight - f.daylightBefore) / 60000).toBeGreaterThan(3.7);
    expect((f.daylight - f.daylightBefore) / 60000).toBeLessThan(4.1);
  });

  it('compares sunlight through the year', () => {
    const y = yearOfSun(30.27, 2026);
    const at = (m: number, d: number) => y.days[indexOfDay({ y: 2026, m, d })];
    expect(y.days.indexOf(1)).toBeGreaterThan(indexOfDay({ y: 2026, m: 5, d: 5 }));
    expect(y.days.indexOf(1)).toBeLessThan(indexOfDay({ y: 2026, m: 6, d: 5 }));
    expect(at(7, 15)).toBeGreaterThan(0.88);
    expect(at(7, 15)).toBeLessThan(0.97);
    expect(at(11, 21)).toBeGreaterThan(0.38);
    expect(at(11, 21)).toBeLessThan(0.5);
    expect(y.strength(-5, 0)).toBe(0);
    expect(y.strength(83.2, indexOfDay({ y: 2026, m: 5, d: 21 }))).toBeGreaterThan(0.98);
    // South of the equator the best day is in December; past the polar circle some days get nothing.
    expect(yearOfSun(-35, 2026).days[indexOfDay({ y: 2026, m: 11, d: 21 })]).toBeGreaterThan(0.99);
    expect(yearOfSun(75, 2026).days[0]).toBe(0);
  });

  it('handles days when the sun never sets or never rises', () => {
    const tromso = { lat: 69.65, lon: 18.96, alt: 0 };
    expect(dayFacts(tromso, { y: 2026, m: 5, d: 21 })).toMatchObject({ daylight: 86400000, dawn: null, dusk: null });
    expect(dayFacts(tromso, { y: 2026, m: 11, d: 21 }).daylight).toBe(0);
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

describe('dragging the sun', () => {
  it('reads the time at a point on or beside the path', () => {
    const place = { lat: 40, lon: 0, alt: 0 };
    const pts = sunPath(place, { y: 2026, m: 2, d: 1 });
    const q = mul(axisAngle([0, 0, 1], -180 * DEG), axisAngle([1, 0, 0], 120 * DEG));
    const v = { q, frame: { w: 1080, h: 1920 }, fov: 65, cover: { scale: 0.4, ox: 0, oy: 0 }, dw: 432, dh: 768 };
    const t = new Date(Date.UTC(2026, 2, 1, 12, 34));
    const s = sunPosition(place, t);
    const [x, y] = displayPoint(v, dirFromAzAlt(s.az, s.alt))!;
    expect(Math.abs(timeAt(v, pts, x, y)!.getTime() - t.getTime())).toBeLessThan(30000);
    expect(Math.abs(timeAt(v, pts, x, y - 20)!.getTime() - t.getTime())).toBeLessThan(15 * 60000);
  });
});

describe('sun lock', () => {
  function disc(w: number, h: number, cx: number, cy: number, r: number, bg = 120): Uint8Array {
    const lum = new Uint8Array(w * h).fill(bg);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) lum[y * w + x] = 255;
    return lum;
  }

  const W = 135;
  const H = 240;
  function paint(lum: Uint8Array, cx: number, cy: number, rx: number, ry = rx, v = 255): Uint8Array {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) lum[y * W + x] = v;
    return lum;
  }

  it('finds a bright disc anywhere in the image', () => {
    for (const [x, y] of [[20, 15], [60, 100], [115, 220]]) {
      const b = findBrightest(disc(W, H, x, y, 4), W, H, 20, 3)!;
      expect(b.x).toBeCloseTo(x + 0.5, 0);
      expect(b.y).toBeCloseTo(y + 0.5, 0);
    }
  });

  it('prefers the sun to a larger bright area, a streak and a glint', () => {
    const lum = disc(W, H, 90, 150, 4);
    paint(lum, 50, 40, 40, 25);
    paint(lum, 60, 200, 30, 2);
    paint(lum, 20, 120, 0.5);
    const b = findBrightest(lum, W, H, 20, 3)!;
    expect([b.x, b.y]).toEqual([90.5, 150.5]);
  });

  it('separates the sun from a sky nearly as bright', () => {
    const b = findBrightest(disc(W, H, 60, 100, 4, 249), W, H, 20, 3)!;
    expect([b.x, b.y]).toEqual([60.5, 100.5]);
  });

  it('finds nothing in a washed-out or dim image, or when the sun is cut off by the edge', () => {
    expect(findBrightest(disc(W, H, 60, 100, 40), W, H, 10, 3)).toBeNull();
    expect(findBrightest(new Uint8Array(W * H).fill(200), W, H, 10, 3)).toBeNull();
    expect(findBrightest(disc(W, H, 0, 100, 4), W, H, 10, 3)).toBeNull();
  });

  const sun = dirFromAzAlt(200, 30);
  /** Raw sensor orientation reading `az`, `el`, and the camera ray of the sun when the sensors need `c`. */
  function sighting(az: number, el: number, c: { yaw: number; pitch: number }): [Quat, Vec3] {
    const raw = mul(axisAngle([0, 0, 1], -az * DEG), axisAngle([1, 0, 0], (90 + el) * DEG));
    return [raw, rotate(conj(correctedQ(raw, c)), sun)];
  }

  /** Lets the shown correction finish gliding. */
  function settle(lock: SunLock, from: number): void {
    for (let t = from; t < from + 5000; t += 16) lock.step(t);
  }

  it('recovers the compass offset, even a very large one', () => {
    for (const off of [-12, 90, 175]) {
      const lock = new SunLock();
      lock.setOn(true);
      for (let i = 0; i < 20; i++) {
        const [raw, ray] = sighting(200 - off + (i % 8) - 4, 28 + (i % 3), { yaw: -off * DEG, pitch: DEG });
        lock.add(raw, sun, ray, i * 100);
      }
      settle(lock, 2000);
      expect(lock.offsetDeg).toBeCloseTo(off, 1);
      expect(lock.pitch / DEG).toBeCloseTo(1, 1);
    }
  });

  it('follows a changing compass error, then holds the offset when off, until reset', () => {
    const lock = new SunLock();
    const see = (off: number, t: number) => {
      const [raw, ray] = sighting(200 - off, 30, { yaw: -off * DEG, pitch: 0 });
      lock.add(raw, sun, ray, t);
    };
    see(10, 0);
    expect(lock.corrected).toBe(false); // off: ignored
    lock.setOn(true);
    for (let t = 0; t < 3000; t += 100) see(10, t);
    settle(lock, 3000);
    expect(lock.offsetDeg).toBeCloseTo(10, 1);
    for (let t = 3000; t < 5500; t += 100) see(14, t);
    settle(lock, 8000);
    expect(lock.offsetDeg).toBeCloseTo(14, 1);
    lock.setOn(false);
    see(30, 5600);
    settle(lock, 13000);
    expect(lock.offsetDeg).toBeCloseTo(14, 1);
    lock.reset();
    expect(lock.offsetDeg).toBe(0);
  });

  it('ignores bright spots at the wrong height, and far from the sun while tracking', () => {
    const lock = new SunLock();
    lock.setOn(true);
    const [raw, ray] = sighting(190, 30, { yaw: -10 * DEG, pitch: 0 });
    const at = (az: number, alt: number) => rotate(conj(raw), dirFromAzAlt(az, alt));
    expect(lock.plausible(raw, at(170, 45), sun, 0)).toBe(false);
    expect(lock.plausible(raw, at(170, 33), sun, 0)).toBe(true);
    for (let t = 0; t < 500; t += 100) lock.add(raw, sun, ray, t);
    expect(lock.plausible(raw, at(170, 33), sun, 500)).toBe(false);
    expect(lock.plausible(raw, at(191, 30), sun, 500)).toBe(true);
    expect(lock.plausible(raw, at(170, 33), sun, 2000)).toBe(true);
  });

  it('takes hold only once sightings agree, and leaves out a stray one', () => {
    const lock = new SunLock();
    lock.setOn(true);
    const see = (off: number, t: number) => {
      const [raw, ray] = sighting(200 - off, 30, { yaw: -off * DEG, pitch: 0 });
      lock.add(raw, sun, ray, t);
    };
    see(40, 0);
    for (let t = 100; t < 500; t += 100) see(10, t);
    expect(lock.tracking(500)).toBe(false);
    see(10, 500);
    expect(lock.tracking(500)).toBe(true);
    settle(lock, 500);
    expect(lock.offsetDeg).toBeCloseTo(10, 1);
  });
});
