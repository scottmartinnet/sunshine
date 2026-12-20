import * as A from 'astronomy-engine';

export interface Place {
  lat: number;
  lon: number;
  alt: number; // metres
}

export interface SunPos {
  az: number; // degrees clockwise from true north
  alt: number; // degrees above horizon, with refraction
}

function observer(p: Place): A.Observer {
  return new A.Observer(p.lat, p.lon, p.alt);
}

export function sunPosition(p: Place, t: Date): SunPos {
  const obs = observer(p);
  const eq = A.Equator(A.Body.Sun, t, obs, true, true);
  const h = A.Horizon(t, obs, eq.ra, eq.dec, 'normal');
  return { az: h.azimuth, alt: h.altitude };
}

/** Local calendar day (device time zone). */
export interface Day {
  y: number;
  m: number; // 0–11
  d: number;
}

export function dayOf(t: Date): Day {
  return { y: t.getFullYear(), m: t.getMonth(), d: t.getDate() };
}

export function dayStart(day: Day): Date {
  return new Date(day.y, day.m, day.d, 0, 0, 0);
}

export function sameDay(a: Day, b: Day): boolean {
  return a.y === b.y && a.m === b.m && a.d === b.d;
}

export interface PathPoint extends SunPos {
  t: Date;
  hour: number | null; // set on whole local hours
}

/** The sun's track over one local day, sampled every `stepMin` minutes (includes points below the horizon). */
export function sunPath(p: Place, day: Day, stepMin = 10): PathPoint[] {
  const pts: PathPoint[] = [];
  for (let min = 0; min <= 24 * 60; min += stepMin) {
    const t = new Date(day.y, day.m, day.d, 0, min, 0);
    const s = sunPosition(p, t);
    pts.push({ ...s, t, hour: min % 60 === 0 ? t.getHours() : null });
  }
  return pts;
}

export interface DayTimes {
  rise: Date | null;
  transit: Date | null;
  set: Date | null;
}

export function dayTimes(p: Place, day: Day): DayTimes {
  const obs = observer(p);
  const start = dayStart(day);
  const rise = A.SearchRiseSet(A.Body.Sun, obs, +1, start, 1)?.date ?? null;
  const set = A.SearchRiseSet(A.Body.Sun, obs, -1, start, 1)?.date ?? null;
  const transit = A.SearchHourAngle(A.Body.Sun, obs, 0, start, +1).time.date;
  const end = new Date(day.y, day.m, day.d + 1);
  const inDay = (t: Date | null) => (t && t >= start && t < end ? t : null);
  return { rise: inDay(rise), transit: inDay(transit), set: inDay(set) };
}

export function solstices(year: number): { june: Date; december: Date } {
  const s = A.Seasons(year);
  return { june: s.jun_solstice.date, december: s.dec_solstice.date };
}

export function daysInYear(year: number): number {
  return Math.round((new Date(year + 1, 0, 1).getTime() - new Date(year, 0, 1).getTime()) / 86400000);
}

export function dayFromIndex(year: number, index: number): Day {
  return dayOf(new Date(year, 0, 1 + index));
}

export function indexOfDay(day: Day): number {
  return Math.round((dayStart(day).getTime() - new Date(day.y, 0, 1).getTime()) / 86400000);
}

/** The Sun's declination (degrees) at local noon for each day of the year. */
export function declinationTable(year: number): number[] {
  const n = daysInYear(year);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = new Date(year, 0, 1 + i, 12);
    out.push(A.Equator(A.Body.Sun, t, new A.Observer(0, 0, 0), true, false).dec);
  }
  return out;
}

/**
 * The other day of the same year whose sun path matches this one: the day with the same
 * declination on the opposite side of the solstice. Null near a solstice, where both sides meet.
 */
export function mirrorDay(table: number[], index: number): number | null {
  const n = table.length;
  const dec = table[index];
  const rising = (i: number) => table[Math.min(i + 1, n - 1)] - table[Math.max(i - 1, 0)] > 0;
  const branch = rising(index);
  let best: number | null = null;
  let bestErr = Infinity;
  for (let i = 0; i < n; i++) {
    if (rising(i) === branch) continue;
    const err = Math.abs(table[i] - dec);
    if (err < bestErr) {
      bestErr = err;
      best = i;
    }
  }
  if (best === null) return null;
  // Allow about one day's change in declination (max ~0.4°/day near the equinoxes).
  if (bestErr > 0.45) return null;
  if (Math.abs(best - index) <= 2) return null;
  return best;
}
