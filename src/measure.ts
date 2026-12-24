import {
  Day,
  PathPoint,
  Place,
  dayFromIndex,
  dayOf,
  daysInYear,
  daysWithin,
  declinationAt,
  declinationCrossings,
  declinationTable,
  fmtDay,
  indexOfDay,
  lerpAz,
  placeKey,
  sunPath,
} from './astro';
import { unproject } from './camera-model';
import { $, Slider } from './dom';
import { azAltFromDir, dirFromAzAlt } from './quat';
import { COLORS, View, displayPoint } from './render';

/** What the measurement needs from the app around it. */
export interface MeasureHost {
  place(): Place | null;
  now(): Date;
  /** The view last drawn, for hit-testing touches. */
  view(): View | null;
  /** Today's path, which a drag can start from. */
  mainPath(): PathPoint[] | null;
}

type Chip = HTMLElement & { label: string; selected: boolean };

/** A measurement path and the dates it matches; the same object until something changes. */
export interface Measured {
  path: PathPoint[] | null;
  day: Day | null; // the one of its dates that the path is for
  dates: string[];
  name: 'A' | 'B';
  color: string;
  legend: string;
}

interface Line {
  name: 'A' | 'B';
  color: string;
  slider: Slider;
  label: HTMLElement;
  pick: number; // which of its two dates it shows hour marks and times for
  chips: { text: HTMLSpanElement; chips: Chip[] } | null;
  cache: { key: string; measured: Measured } | null;
}

// The sliders sweep the sun's path evenly from the December solstice (0) to the June
// solstice (SLIDER_MAX), i.e. linearly in the sun's declination.
const SLIDER_MAX = 1000;
const GRAB_PX = 26;

const dayFmt = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' });
/** "Feb 3 – 25", "Jan 30 – Feb 2"; a range over New Year keeps its order. */
function fmtRange(a: Day, b: Day): string {
  const da = new Date(a.y, a.m, a.d);
  const db = new Date(b.y, b.m, b.d);
  return db >= da ? dayFmt.formatRange(da, db) : `${fmtDay(a)} – ${fmtDay(b)}`;
}

/** Measure mode: one or two extra sun paths, set with sliders or by dragging them on the view. */
export class Measure {
  on = false;
  private useB = false; // second path shown
  private a = line('A', COLORS.a);
  private b = line('B', COLORS.b);
  private declCache: { year: number; table: number[]; lo: number; hi: number } | null = null;
  private dayPaths = new Map<string, PathPoint[]>(); // by day, small cache
  private uiQueued = false;

  constructor(private host: MeasureHost) {
    $('measureBtn').addEventListener('click', () => this.setOn(!this.on));
    for (const l of [this.a, this.b]) l.slider.addEventListener('input', () => this.scheduleUi());
    $('addB').addEventListener('click', () => this.setUseB(true));
    $('removeB').addEventListener('click', () => this.setUseB(false));
  }

  private setOn(on: boolean): void {
    this.on = on;
    $('measure').hidden = !on;
    $('measureBtn').classList.toggle('on', on);
    if (on) this.updateUi();
  }

  private setUseB(on: boolean): void {
    this.useB = on;
    this.updateUi();
  }

  /** Put the sliders at today (and a month later), at the start and when the year changes. */
  resetSliders(): void {
    const n = daysInYear(this.year);
    const today = indexOfDay(dayOf(this.host.now()));
    for (const [l, i] of [[this.a, today], [this.b, Math.min(n - 1, today + 30)]] as const) {
      l.slider.max = SLIDER_MAX;
      l.slider.value = Math.round(this.sliderFor(this.decl.table[i]));
    }
    this.updateUi();
  }

  /** The paths to draw. */
  shown(): Measured[] {
    if (!this.on) return [];
    return (this.useB ? [this.a, this.b] : [this.a]).map((l) => this.measured(l));
  }

  // ---------- Dates and paths ----------

  private get year(): number {
    return this.host.now().getFullYear();
  }

  private get decl(): { table: number[]; lo: number; hi: number } {
    if (this.declCache?.year !== this.year) {
      const table = declinationTable(this.year);
      this.declCache = { year: this.year, table, lo: Math.min(...table), hi: Math.max(...table) };
    }
    return this.declCache;
  }

  private decOf(l: Line): number {
    const { lo, hi } = this.decl;
    return lo + ((hi - lo) * Number(l.slider.value)) / SLIDER_MAX;
  }

  private sliderFor(dec: number): number {
    const { lo, hi } = this.decl;
    return ((dec - lo) / (hi - lo)) * SLIDER_MAX;
  }

  private dayPath(index: number): PathPoint[] | null {
    const place = this.host.place();
    if (!place) return null;
    const day = dayFromIndex(this.year, Math.max(0, Math.min(daysInYear(this.year) - 1, index)));
    const key = `${placeKey(place)}|${day.y}-${day.m}-${day.d}`;
    let pts = this.dayPaths.get(key);
    if (!pts) {
      pts = sunPath(place, day, 5);
      this.dayPaths.set(key, pts);
      if (this.dayPaths.size > 16) this.dayPaths.delete(this.dayPaths.keys().next().value!);
    }
    return pts;
  }

  private measured(l: Line): Measured {
    const place = this.host.place();
    const key = `${place && placeKey(place)}|${this.year}|${l.slider.value}|${l.pick}`;
    if (l.cache?.key !== key) {
      const xs = declinationCrossings(this.decl.table, this.decOf(l));
      const dates = xs.map((x) => fmtDay(dayFromIndex(this.year, Math.round(x))));
      const legend = `${l.name} · ${dates.length === 1 ? `${dates[0]} (solstice)` : dates.join(' · ')}`;
      const x = xs[Math.min(l.pick, xs.length - 1)];
      l.cache = { key, measured: { path: x === undefined ? null : this.pathAt(x), day: x === undefined ? null : dayFromIndex(this.year, Math.round(x)), dates, name: l.name, color: l.color, legend } };
    }
    return l.cache.measured;
  }

  /** The path at a fractional day index, blended between the two days around it so it moves smoothly. */
  private pathAt(x: number): PathPoint[] | null {
    const i = Math.floor(x);
    const f = x - i;
    const a = this.dayPath(i);
    const b = this.dayPath(i + 1);
    if (!a || !b || f < 1e-3 || a.length !== b.length) return a;
    return a.map((p, k) => ({ ...p, az: lerpAz(p.az, b[k].az, f), alt: p.alt + (b[k].alt - p.alt) * f }));
  }

  // ---------- Panel ----------

  /** Coalesce rapid updates (slider and line drags) into one per frame. */
  private scheduleUi(): void {
    if (this.uiQueued) return;
    this.uiQueued = true;
    requestAnimationFrame(() => {
      this.uiQueued = false;
      this.updateUi();
    });
  }

  private updateUi(): void {
    $('rowB').hidden = !this.useB;
    $('addB').hidden = this.useB;
    this.renderDates(this.a);
    if (this.useB) this.renderDates(this.b);
    const windows = this.useB ? this.windows() : [];
    $('window').textContent = windows.length ? `A–B: ${windows.join(', ')}` : '';
  }

  /** The matching dates as tappable chips; the picked one is highlighted. */
  private renderDates(l: Line): void {
    // Built once and updated in place: Material chips are costly to create on every drag step.
    if (!l.chips) {
      const text = document.createElement('span');
      const chips = [0, 1].map((i) => {
        const c = document.createElement('md-filter-chip') as Chip;
        c.addEventListener('click', () => {
          l.pick = i;
          c.selected = true; // a tap on the picked chip must not unselect it
          this.updateUi();
        });
        return c;
      });
      l.label.replaceChildren(text, ...chips);
      l.chips = { text, chips };
    }
    const { dates } = this.measured(l);
    const { text, chips } = l.chips;
    const two = dates.length === 2;
    const chosen = Math.min(l.pick, dates.length - 1);
    text.hidden = two;
    text.textContent = two || !dates.length ? '' : `${dates[0]} (solstice)`;
    chips.forEach((c, i) => {
      c.hidden = !two;
      if (!two) return;
      if (c.label !== dates[i]) c.label = dates[i];
      if (c.selected !== (i === chosen)) c.selected = i === chosen;
      c.title = i === chosen ? 'Hour marks and times are for this date' : 'Show hour marks and times for this date';
    });
  }

  /** The times of year when the sun's path lies between A and B, e.g. "Feb 7 – Apr 13 (66d)". */
  private windows(): string[] {
    const y = this.year;
    const { table } = this.decl;
    const da = this.decOf(this.a);
    const db = this.decOf(this.b);
    // Snap run ends to the same rounded crossing dates the A and B readouts show.
    const xs = [...declinationCrossings(table, da), ...declinationCrossings(table, db)];
    const snap = (i: number) => {
      const x = xs.find((v) => Math.abs(v - i) <= 1);
      return x === undefined ? i : Math.round(x);
    };
    return daysWithin(table, Math.min(da, db), Math.max(da, db)).map(([r0, r1]) => {
      const s0 = snap(r0);
      const s1 = snap(r1);
      const len = s1 >= s0 ? s1 - s0 + 1 : daysInYear(y) - s0 + s1 + 1;
      return `${fmtRange(dayFromIndex(y, s0), dayFromIndex(y, s1))} (${len}d)`;
    });
  }

  // ---------- Dragging paths on the view ----------

  /** Which line a touch at (x, y) grabs, if any. Today's path counts as A. */
  private lineAt(x: number, y: number): Line | null {
    const v = this.host.view();
    if (!v || !this.host.place()) return null;
    const cands: [Line, PathPoint[] | null][] = [];
    if (this.on) cands.push([this.a, this.measured(this.a).path]);
    if (this.on && this.useB) cands.push([this.b, this.measured(this.b).path]);
    cands.push([this.a, this.host.mainPath()]);
    let best: Line | null = null;
    let bestD = GRAB_PX;
    for (const [l, pts] of cands) {
      const d = pts ? distToPath(v, pts, x, y) : Infinity;
      if (d < bestD) [best, bestD] = [l, d];
    }
    return best;
  }

  /** Slider value whose path runs through display point (x, y). */
  private sliderAt(x: number, y: number): number | null {
    const v = this.host.view();
    const place = this.host.place();
    if (!v || !place) return null;
    const px: [number, number] = [(x - v.cover.ox) / v.cover.scale, (y - v.cover.oy) / v.cover.scale];
    const { az, alt } = azAltFromDir(unproject(v.q, px, v.frame, v.fov));
    return Math.max(0, Math.min(SLIDER_MAX, this.sliderFor(declinationAt(place.lat, az, alt))));
  }

  /** A and B can be dragged straight on the view; grabbing today's path starts A there. */
  enableDrag(el: HTMLElement): void {
    let drag: { id: number; slider: Slider } | null = null;
    const move = (x: number, y: number) => {
      const val = drag && this.sliderAt(x, y);
      if (!drag || val === null) return;
      drag.slider.value = Math.round(val);
      this.scheduleUi();
    };
    el.addEventListener(
      'pointerdown',
      (e) => {
        if (drag) {
          e.stopImmediatePropagation(); // one line at a time; ignore extra fingers
          return;
        }
        const hit = this.lineAt(e.clientX, e.clientY);
        if (!hit) return;
        e.stopImmediatePropagation();
        if (!this.on) this.setOn(true);
        drag = { id: e.pointerId, slider: hit.slider };
        el.setPointerCapture(e.pointerId);
        el.style.cursor = 'grabbing';
        move(e.clientX, e.clientY);
      },
      { capture: true },
    );
    el.addEventListener('pointermove', (e) => {
      if (drag?.id === e.pointerId) move(e.clientX, e.clientY);
      else if (!drag && e.pointerType === 'mouse' && e.buttons === 0) el.style.cursor = this.lineAt(e.clientX, e.clientY) ? 'grab' : '';
    });
    const end = (e: PointerEvent) => {
      if (drag?.id !== e.pointerId) return;
      drag = null;
      el.style.cursor = '';
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
}

function line(name: 'A' | 'B', color: string): Line {
  return { name, color, slider: $<Slider>(`slider${name}`), label: $(`label${name}`), pick: 0, chips: null, cache: null };
}

/** Distance in display pixels from (x, y) to a drawn path. */
function distToPath(v: View, pts: PathPoint[], x: number, y: number): number {
  let best = Infinity;
  let prev: [number, number] | null = null;
  for (const p of pts) {
    const d = displayPoint(v, dirFromAzAlt(p.az, p.alt));
    if (d && prev && Math.hypot(d[0] - prev[0], d[1] - prev[1]) < 400) {
      const [ax, ay] = prev;
      const dx = d[0] - ax;
      const dy = d[1] - ay;
      const len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
      best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
    prev = d;
  }
  return best;
}
