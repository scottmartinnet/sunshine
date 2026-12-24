import { Day, DayFacts, PathPoint, YearOfSun, dayFacts, dayOf, fmtDay, indexOfDay, placeKey, sunPosition, yearOfSun } from './astro';
import { $ } from './dom';
import { horizonCrossings } from './render';
import type { Fix } from './sensors';

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
/** "117° ESE" */
export function fmtAz(az: number): string {
  return `${Math.round(az) % 360}° ${POINTS[Math.round(az / 22.5) % 16]}`;
}

/** "10h 12m" */
export function fmtDuration(ms: number): string {
  const min = Math.round(ms / 60000);
  return `${Math.floor(min / 60)}h ${min % 60}m`;
}

/** "+1m 5s", "−8s"; long differences without the seconds: "+6h 55m". */
export function fmtChange(ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  const size = s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : fmtDuration(Math.abs(ms));
  return `${s === 0 ? '' : ms > 0 ? '+' : '−'}${size}`;
}

/** "20.6°"; below the horizon "−4.0°". */
function fmtElevation(alt: number): string {
  return `${alt.toFixed(1).replace('-', '−')}°`;
}

function fmtShare(x: number): string {
  return `${Math.round(x * 100)}%`;
}

const timeFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
/** "7:39 AM", to the nearest minute like the times on the paths. */
export function fmtTime12(t: Date): string {
  return timeFmt.format(new Date(Math.round(t.getTime() / 60000) * 60000));
}

/** Name of the solstice tracks: day length hardly changes there, so the table shows no change per day. */
export const SOLSTICE = 'Solstice';

/** A sun path on the view, as the table's columns show it. */
export interface Track {
  name: string;
  color: string;
  day: Day;
  path: PathPoint[];
}

type Cell = [value: string, detail?: string];
const NONE: Cell = ['—'];

function el(tag: string, [value, detail]: Cell): HTMLElement {
  const e = document.createElement(tag);
  e.textContent = value;
  if (detail) {
    const small = document.createElement('small');
    small.textContent = detail;
    e.append(small);
  }
  return e;
}

/** The Sun data sheet: where the sun is now and the times of each path shown, kept current while open. */
export class Info {
  private facts = new Map<string, DayFacts>();
  private years = new Map<string, YearOfSun>();
  private timer = 0;

  /** `tracks`: the paths on the view, today's first. */
  constructor(
    private place: () => Fix | null,
    private tracks: () => Track[],
  ) {}

  open(): void {
    $('sunInfo').hidden = false;
    clearInterval(this.timer);
    this.timer = window.setInterval(() => this.update(), 1000);
    this.update();
  }

  close(): void {
    $('sunInfo').hidden = true;
    clearInterval(this.timer);
  }

  private update(): void {
    const now = new Date();
    const place = this.place();
    const date = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    $('infoDate').textContent = `${date} · ${timeFmt.format(now)}`; // as a clock shows it: not rounded
    $('infoTable').hidden = !place;
    if (!place) {
      this.showNow([['Sun now', 'Waiting for location…']]);
      return;
    }
    const sun = sunPosition(place, now);
    const strength = this.yearFor(place, now.getFullYear()).strength(sun.alt, indexOfDay(dayOf(now)));
    this.showNow([
      ['Direction', fmtAz(sun.az)],
      ['Elevation', fmtElevation(sun.alt)],
      ['Strength', fmtShare(strength)],
    ]);
    this.showTable(place, this.tracks());
  }

  private factsFor(place: Fix, day: Day): DayFacts {
    const key = `${placeKey(place)}|${day.y}-${day.m}-${day.d}`;
    let f = this.facts.get(key);
    if (!f) {
      f = dayFacts(place, day);
      this.facts.set(key, f);
      if (this.facts.size > 16) this.facts.delete(this.facts.keys().next().value!);
    }
    return f;
  }

  private yearFor(place: Fix, year: number): YearOfSun {
    const key = `${place.lat.toFixed(2)}|${year}`;
    let y = this.years.get(key);
    if (!y) {
      y = yearOfSun(place.lat, year);
      this.years.clear();
      this.years.set(key, y);
    }
    return y;
  }

  /** The sun at this moment: a row of figures under their names. */
  private showNow(figures: [label: string, value: string][]): void {
    $('infoNow').replaceChildren(
      ...figures.map(([label, value]) => {
        const div = document.createElement('div');
        div.append(el('dt', [label]), el('dd', [value]));
        return div;
      }),
    );
  }

  private showTable(place: Fix, tracks: Track[]): void {
    if (!tracks.length) return;
    const cols = tracks.map((t) => ({ ...t, f: this.factsFor(place, t.day), crossings: horizonCrossings(t.path) }));
    type Col = (typeof cols)[number];
    // From the path itself, so they agree with the times written on it.
    const cross = (c: Col, rising: boolean): Cell => {
      const x = c.crossings.find((x) => x.rising === rising);
      return x ? [fmtTime12(x.t), fmtAz(x.az)] : NONE;
    };
    const time = (t: Date | null): Cell => (t ? [fmtTime12(t)] : NONE);
    const rows: [Cell, (c: Col) => Cell][] = [
      [['First light'], (c) => time(c.f.dawn)],
      [['Sunrise'], (c) => cross(c, true)],
      [['Solar noon', 'elevation'], (c) => [fmtTime12(c.f.noon), fmtElevation(c.f.noonAlt)]],
      [['Sunset'], (c) => cross(c, false)],
      [['Last light'], (c) => time(c.f.dusk)],
      [['Daylight', 'vs. today'], (c) => [fmtDuration(c.f.daylight), c === cols[0] ? undefined : fmtChange(c.f.daylight - cols[0].f.daylight)]],
      [['Change', 'per day'], (c) => (c.name === SOLSTICE ? NONE : [fmtChange(c.f.daylight - c.f.daylightBefore)])],
      [['Sun energy', 'of best day'], (c) => [fmtShare(this.yearFor(place, c.day.y).days[indexOfDay(c.day)])]],
    ];
    const row = (...cells: HTMLElement[]) => {
      const tr = document.createElement('tr');
      tr.append(...cells);
      return tr;
    };
    const heads = cols.map((c) => {
      const th = el('th', [c.name, fmtDay(c.day)]);
      th.style.color = c.color;
      return th;
    });
    $('infoTable').replaceChildren(
      row(document.createElement('td'), ...heads),
      ...rows.map(([label, value]) => row(el('th', label), ...cols.map((c) => el('td', value(c))))),
    );
  }
}
