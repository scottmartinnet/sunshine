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

/** Places within about 100 m share a key (and cached paths). */
export function placeKey(p: Place): string {
  return `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`;
}

/** Between two azimuths, the short way round (0–360). */
export function lerpAz(a: number, b: number, f: number): number {
  const d = ((b - a + 540) % 360) - 180;
  return (a + d * f + 360) % 360;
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

/**
 * The declination (degrees) of the sky point seen at azimuth `az`, apparent altitude `alt`
 * from latitude `lat`: the declination whose daily path passes through that point.
 */
export function declinationAt(lat: number, az: number, alt: number): number {
  const D = Math.PI / 180;
  const h = (alt + A.InverseRefraction('normal', alt)) * D; // undo refraction, as paths include it
  const s = Math.sin(lat * D) * Math.sin(h) + Math.cos(lat * D) * Math.cos(h) * Math.cos(az * D);
  return Math.asin(Math.max(-1, Math.min(1, s))) / D;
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

function dayStart(day: Day): Date {
  return new Date(day.y, day.m, day.d, 0, 0, 0);
}

/** "Dec 22" in the user's language. */
export function fmtDay(d: Day): string {
  return dayStart(d).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function sameDay(a: Day, b: Day): boolean {
  return a.y === b.y && a.m === b.m && a.d === b.d;
}

export interface PathPoint extends SunPos {
  t: Date;
  hour: number | null; // set on whole local hours
}

/**
 * The sun's track over one local day, from midnight to the next midnight, sampled every
 * `stepMin` minutes of real time (includes points below the horizon). Hour marks are the
 * local clock hours on that date, so daylight-saving changeover days come out right:
 * 23 hours in spring (no 2:00), 25 in autumn (1:00 twice).
 */
export function sunPath(p: Place, day: Day, stepMin = 10): PathPoint[] {
  const pts: PathPoint[] = [];
  const start = dayStart(day).getTime();
  const end = new Date(day.y, day.m, day.d + 1).getTime();
  for (let ms = start; ms <= end; ms += stepMin * 60000) {
    const t = new Date(ms);
    const s = sunPosition(p, t);
    pts.push({ ...s, t, hour: t.getMinutes() === 0 ? t.getHours() : null });
  }
  return pts;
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
 * Where the noon declination crosses `dec` during the year: fractional day indexes, in
 * date order. Usually two (one on each side of the June solstice); one at a solstice.
 */
export function declinationCrossings(table: number[], dec: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < table.length - 1; i++) {
    const a = table[i] - dec;
    const b = table[i + 1] - dec;
    if (a === 0) out.push(i);
    else if (a * b < 0) out.push(i + a / (a - b));
  }
  if (table[table.length - 1] === dec) out.push(table.length - 1);
  // Merge touches at an extreme (the path turns there).
  return out.filter((x, k) => k === 0 || x - out[k - 1] > 1.5);
}

/** Runs of days whose noon declination lies within [lo, hi], as inclusive [start, end] indexes. */
export function daysWithin(table: number[], lo: number, hi: number): [number, number][] {
  const runs: [number, number][] = [];
  let start = -1;
  for (let i = 0; i < table.length; i++) {
    const inside = table[i] >= lo && table[i] <= hi;
    if (inside && start < 0) start = i;
    if (!inside && start >= 0) {
      runs.push([start, i - 1]);
      start = -1;
    }
  }
  if (start >= 0) runs.push([start, table.length - 1]);
  // A run through New Year: join the December end to the January start.
  if (runs.length > 1 && runs[0][0] === 0 && runs[runs.length - 1][1] === table.length - 1) {
    const last = runs.pop()!;
    runs[0] = [last[0], runs[0][1]];
  }
  return runs;
}

/** The sun's upper edge is on the horizon when its centre is at this apparent altitude (minus its radius). */
export const RISE_SET_ALT = -0.2666;

export interface DayFacts {
  dawn: Date | null; // civil: the sun 6° below the horizon
  dusk: Date | null;
  noon: Date; // when the sun crosses the meridian
  noonAlt: number;
  daylight: number; // ms with the sun up
  daylightBefore: number; // the same for the day before
}

/** The times that make up one local day. */
export function dayFacts(p: Place, day: Day): DayFacts {
  const obs = observer(p);
  const start = dayStart(day);
  const end = new Date(day.y, day.m, day.d + 1);
  const civil = (direction: number) => {
    const t = A.SearchAltitude(A.Body.Sun, obs, direction, start, 1.1, -6)?.date;
    return t && t < end ? t : null;
  };
  const noon = A.SearchHourAngle(A.Body.Sun, obs, 0, start).time.date;
  return {
    dawn: civil(+1),
    dusk: civil(-1),
    noon,
    noonAlt: sunPosition(p, noon).alt,
    daylight: daylight(p, day),
    daylightBefore: daylight(p, dayOf(new Date(day.y, day.m, day.d - 1))),
  };
}

/** Milliseconds of a local day with the sun up, to the second: days are compared with each other. */
function daylight(p: Place, day: Day): number {
  const up = (ms: number) => sunPosition(p, new Date(ms)).alt >= RISE_SET_ALT;
  const pts = sunPath(p, day);
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1].t.getTime();
    const b = pts[i].t.getTime();
    const upA = pts[i - 1].alt >= RISE_SET_ALT;
    const upB = pts[i].alt >= RISE_SET_ALT;
    if (upA === upB) {
      total += upA ? b - a : 0;
      continue;
    }
    let lo = a;
    let hi = b;
    while (hi - lo > 100) {
      const mid = (lo + hi) / 2;
      if (up(mid) === upA) lo = mid;
      else hi = mid;
    }
    total += upA ? lo - a : b - lo;
  }
  return total;
}

/**
 * Sunlight on flat ground under a clear sky, W/m², for the sine of the sun's altitude
 * (Haurwitz's model: the lower the sun, the more air its light passes through).
 */
function clearSky(sinAlt: number): number {
  return sinAlt <= 0 ? 0 : 1098 * sinAlt * Math.exp(-0.057 / sinAlt);
}

/** Sunlight's strength against its yearly mean: Earth is nearest the sun in early January. */
function nearness(dayIndex: number): number {
  return 1 + 0.0334 * Math.cos((2 * Math.PI * (dayIndex - 3)) / 365.25);
}

/** Clear-sky sunlight on flat ground through a year, as shares (0–1) of the year's peaks. */
export interface YearOfSun {
  /** Each day's total energy, by day index, against the best day's. */
  days: number[];
  /** Strength with the sun at altitude `alt` (degrees) against the strongest noon's. */
  strength(alt: number, dayIndex: number): number;
}

export function yearOfSun(lat: number, year: number): YearOfSun {
  const D = Math.PI / 180;
  const STEPS = 144; // of the half day from noon to midnight; the other half is alike
  let peakNoon = 0;
  const totals = declinationTable(year).map((dec, i) => {
    const a = Math.sin(lat * D) * Math.sin(dec * D);
    const b = Math.cos(lat * D) * Math.cos(dec * D);
    peakNoon = Math.max(peakNoon, nearness(i) * clearSky(a + b));
    let sum = 0;
    for (let k = 0; k < STEPS; k++) sum += clearSky(a + b * Math.cos((Math.PI * (k + 0.5)) / STEPS));
    return nearness(i) * sum;
  });
  const best = Math.max(...totals);
  return {
    days: totals.map((t) => t / best),
    strength: (alt, i) => Math.min(1, (nearness(i) * clearSky(Math.sin(alt * D))) / peakNoon),
  };
}
