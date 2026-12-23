import { version } from '../package.json';
import { fillIcons } from './md';
import {
  Day,
  PathPoint,
  dayFromIndex,
  declinationAt,
  dayOf,
  daysInYear,
  declinationTable,
  indexOfDay,
  declinationCrossings,
  daysWithin,
  sameDay,
  solstices,
  sunPath,
  sunPosition,
} from './astro';
import { Camera } from './camera';
import { Cover, Frame, correctedQ, coverFit, focalPx, project, unproject } from './camera-model';
import { DEG, Quat, Vec3, azAltFromDir, dirFromAzAlt, rotate } from './quat';
import { LabelLayout, PathLayer, PathStyle, View, displayPoint, drawCompass, drawPath, drawSeenSun, drawSun } from './render';
import { Fix, Orientation, savePlace, savedPlace, watchLocation } from './sensors';
import { SunLock, findBrightest, luminance } from './sunlock';
import { FovFromMotion, toGray } from './fovmotion';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** Material Web slider (md-slider): numeric value, min, max. */
type Slider = HTMLElement & { value: number; min: number; max: number; step: number };
fillIcons();

const video = $<HTMLVideoElement>('cam');
const canvas = $<HTMLCanvasElement>('overlay');
const ctx = canvas.getContext('2d')!;
const ui = {
  heading: $('heading'),
  legend: $('legend'),
  lock: $<HTMLButtonElement>('lock'),
  offset: $('offset'),
  offsetReset: $<HTMLButtonElement>('offsetReset'),
  date: $<HTMLInputElement>('date'),
  time: $<HTMLInputElement>('time'),
  now: $<HTMLButtonElement>('now'),
  measureBtn: $<HTMLButtonElement>('measureBtn'),
  freezeBtn: $<HTMLButtonElement>('freezeBtn'),
  settingsBtn: $<HTMLButtonElement>('settingsBtn'),
  measure: $('measure'),
  sliderA: $<Slider>('sliderA'),
  sliderB: $<Slider>('sliderB'),
  addB: $<HTMLButtonElement>('addB'),
  removeB: $<HTMLButtonElement>('removeB'),
  rowB: $('rowB'),
  labelA: $('labelA'),
  labelB: $('labelB'),
  window: $('window'),
  settings: $('settings'),
  fov: $<Slider>('fov'),
  fovVal: $('fovVal'),
  fovNote: $('fovNote'),
  fovAuto: $<HTMLButtonElement>('fovAuto'),
  fovTurns: $('fovTurns'),
  fovDiag: $('fovDiag'),
  diag: $('diag'),
  closeSettings: $<HTMLButtonElement>('closeSettings'),
  start: $('start'),
  startBtn: $<HTMLButtonElement>('startBtn'),
  startMsg: $('startMsg'),
  toast: $('toast'),
};

// ---------- State ----------

const FOV_KEY = 'sunshine.fov';
const DEFAULT_FOV = 65; // long-side FOV of a typical phone main camera in video mode

type FovSource = 'default' | 'manual' | 'motion';

function loadFov(): { fov: number; source: FovSource } {
  try {
    const v = JSON.parse(localStorage.getItem(FOV_KEY) ?? 'null');
    if (v && typeof v.fov === 'number' && (v.source === 'manual' || v.source === 'motion')) return { fov: v.fov, source: v.source };
  } catch {
    /* ignore */
  }
  return { fov: DEFAULT_FOV, source: 'default' };
}
function saveFov(fov: number, source: FovSource): void {
  localStorage.setItem(FOV_KEY, JSON.stringify({ fov, source }));
}

const fovSetting = loadFov();
const orientation = new Orientation();
const camera = new Camera(video);
const lock = new SunLock();
let cameraFov = fovSetting.fov; // degrees, across the video's long side
const fovMotion = new FovFromMotion();

let place: Fix | null = savedPlace();
let live = true; // date/time follow the clock
let selected = new Date();
let measuring = false;
let useB = false; // second measurement path shown
let frozen: { image: HTMLCanvasElement; screenQ: Quat; frame: Frame; diag: object } | null = null;
let fovSource: FovSource = fovSetting.source;

interface PathSet {
  key: string;
  main: PathPoint[];
  june: PathPoint[];
  december: PathPoint[];
  juneDay: Day;
  decDay: Day;
}
let paths: PathSet | null = null;
let lastView: View | null = null; // the view last drawn, for hit-testing touches
const dayPaths = new Map<string, PathPoint[]>(); // measurement paths by day, small cache
let declTable: { year: number; table: number[] } | null = null;

// ---------- Helpers ----------

const fmtDay = (d: Day) => new Date(d.y, d.m, d.d).toLocaleDateString([], { month: 'short', day: 'numeric' });
const dayFmt = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' });
/** "Feb 3 – 25", "Jan 30 – Feb 2"; a range over New Year keeps its order. */
const fmtRange = (a: Day, b: Day) => {
  const da = new Date(a.y, a.m, a.d);
  const db = new Date(b.y, b.m, b.d);
  return db >= da ? dayFmt.formatRange(da, db) : `${fmtDay(a)} – ${fmtDay(b)}`;
};
const pad = (n: number) => String(n).padStart(2, '0');

function toast(msg: string, ms = 4000): void {
  ui.toast.textContent = msg;
  ui.toast.hidden = false;
  clearTimeout((toast as unknown as { t?: number }).t);
  (toast as unknown as { t?: number }).t = window.setTimeout(() => (ui.toast.hidden = true), ms);
}

function placeKey(): string {
  return place ? `${place.lat.toFixed(3)},${place.lon.toFixed(3)}` : '';
}

function ensurePaths(): void {
  if (!place) return;
  const day = dayOf(selected);
  const key = `${placeKey()}|${day.y}-${day.m}-${day.d}`;
  if (paths?.key === key) return;
  const s = solstices(day.y);
  const juneDay = dayOf(s.june);
  const decDay = dayOf(s.december);
  paths = { key, main: sunPath(place, day), june: sunPath(place, juneDay), december: sunPath(place, decDay), juneDay, decDay };
}

function measureYear(): number {
  return selected.getFullYear();
}

function ensureDeclTable(): number[] {
  const y = measureYear();
  if (declTable?.year !== y) declTable = { year: y, table: declinationTable(y) };
  return declTable.table;
}

// Measurement sliders sweep the sun's path evenly from the December solstice (0) to the
// June solstice (SLIDER_MAX), i.e. linearly in the sun's declination.
const SLIDER_MAX = 1000;

function sliderDec(value: number): number {
  const t = ensureDeclTable();
  const lo = Math.min(...t);
  const hi = Math.max(...t);
  return lo + ((hi - lo) * value) / SLIDER_MAX;
}

function sliderForDay(index: number): number {
  const t = ensureDeclTable();
  const lo = Math.min(...t);
  const hi = Math.max(...t);
  return Math.round(((t[index] - lo) / (hi - lo)) * SLIDER_MAX);
}

function dayPath(index: number): PathPoint[] | null {
  if (!place) return null;
  const n = daysInYear(measureYear());
  const day = dayFromIndex(measureYear(), Math.max(0, Math.min(n - 1, index)));
  const key = `${placeKey()}|${day.y}-${day.m}-${day.d}`;
  let pts = dayPaths.get(key);
  if (!pts) {
    pts = sunPath(place, day, 5);
    dayPaths.set(key, pts);
    if (dayPaths.size > 16) dayPaths.delete(dayPaths.keys().next().value!);
  }
  return pts;
}

/** The path for a slider position: blended between the two days around the first matching date, so it moves smoothly. */
function measurePath(value: number, pick = 0): PathPoint[] | null {
  const xs = declinationCrossings(ensureDeclTable(), sliderDec(value));
  const x = xs[Math.min(pick, xs.length - 1)];
  if (x === undefined) return null;
  const i = Math.floor(x);
  const f = x - i;
  const a = dayPath(i);
  const b = dayPath(i + 1);
  if (!a) return null;
  if (!b || f < 1e-3 || a.length !== b.length) return a;
  return a.map((p, k) => {
    const q = b[k];
    let daz = q.az - p.az;
    if (daz > 180) daz -= 360;
    if (daz < -180) daz += 360;
    return { ...p, az: (p.az + daz * f + 360) % 360, alt: p.alt + (q.alt - p.alt) * f };
  });
}

/** Which of its two dates each measurement path shows hour marks and times for. */
const pick = { a: 0, b: 0 };

function matchNames(value: number): string[] {
  const y = measureYear();
  return declinationCrossings(ensureDeclTable(), sliderDec(value)).map((x) => fmtDay(dayFromIndex(y, Math.round(x))));
}

/** The matching dates as tappable chips; the picked one is highlighted. */
type Chip = HTMLElement & { label: string; selected: boolean };
const chipSets = new Map<HTMLElement, { text: HTMLSpanElement; chips: Chip[] }>();

function renderDateChips(el: HTMLElement, value: number, line: 'a' | 'b'): void {
  // Built once and updated in place: Material chips are costly to create on every drag step.
  let set = chipSets.get(el);
  if (!set) {
    const text = document.createElement('span');
    const chips = [0, 1].map((i) => {
      const c = document.createElement('md-filter-chip') as Chip;
      c.addEventListener('click', () => {
        pick[line] = i;
        c.selected = true; // a tap on the picked chip must not unselect it
        updateMeasureUi();
      });
      return c;
    });
    el.replaceChildren(text, ...chips);
    set = { text, chips };
    chipSets.set(el, set);
  }
  const names = matchNames(value);
  const two = names.length === 2;
  const chosen = Math.min(pick[line], names.length - 1);
  set.text.hidden = two;
  set.text.textContent = two ? '' : names.length ? `${names[0]} (solstice)` : '';
  set.chips.forEach((c, i) => {
    c.hidden = !two;
    if (!two) return;
    if (c.label !== names[i]) c.label = names[i];
    if (c.selected !== (i === chosen)) c.selected = i === chosen;
    c.title = i === chosen ? 'Hour marks and times are for this date' : 'Show hour marks and times for this date';
  });
}

/** Legend text for a measurement path: its dates, as before the date picker. */
function legendDates(value: number): string {
  const names = matchNames(value);
  return names.length === 1 ? `${names[0]} (solstice)` : names.join(' · ');
}

// ---------- UI updates ----------

function syncDateInputs(): void {
  ui.date.value = `${selected.getFullYear()}-${pad(selected.getMonth() + 1)}-${pad(selected.getDate())}`;
  ui.time.value = `${pad(selected.getHours())}:${pad(selected.getMinutes())}`;
  ui.now.classList.toggle('on', live);
}

function setupSliders(): void {
  for (const sl of [ui.sliderA, ui.sliderB]) sl.max = SLIDER_MAX;
  const n = daysInYear(measureYear());
  const today = indexOfDay(dayOf(selected));
  ui.sliderA.value = sliderForDay(today);
  ui.sliderB.value = sliderForDay(Math.min(n - 1, today + 30));
  updateMeasureUi();
}

/** Coalesce rapid updates (slider and line drags) into one per frame. */
let measureUiQueued = false;
function scheduleMeasureUi(): void {
  if (measureUiQueued) return;
  measureUiQueued = true;
  requestAnimationFrame(() => {
    measureUiQueued = false;
    updateMeasureUi();
  });
}

function updateMeasureUi(): void {
  const a = Number(ui.sliderA.value);
  const b = Number(ui.sliderB.value);
  ui.rowB.hidden = !useB;
  ui.addB.hidden = useB;
  renderDateChips(ui.labelA, a, 'a');
  if (useB) renderDateChips(ui.labelB, b, 'b');
  if (useB) {
    const y = measureYear();
    const da = sliderDec(a);
    const db = sliderDec(b);
    const table = ensureDeclTable();
    const runs = daysWithin(table, Math.min(da, db), Math.max(da, db));
    const n = daysInYear(y);
    // Snap run ends to the same rounded crossing dates the A and B readouts show.
    const xs = [...declinationCrossings(table, da), ...declinationCrossings(table, db)];
    const snap = (i: number) => {
      const x = xs.find((v) => Math.abs(v - i) <= 1);
      return x === undefined ? i : Math.round(x);
    };
    const parts = runs.map(([r0, r1]) => {
      const s0 = snap(r0);
      const s1 = snap(r1);
      const len = s1 >= s0 ? s1 - s0 + 1 : n - s0 + s1 + 1;
      return `${fmtRange(dayFromIndex(y, s0), dayFromIndex(y, s1))} (${len}d)`;
    });
    ui.window.textContent = parts.length ? `A–B: ${parts.join(', ')}` : '';
  } else {
    ui.window.textContent = '';
  }
}

function updateFovUi(): void {
  ui.fov.value = Math.round(cameraFov * 2) / 2;
  ui.fovVal.textContent = `${cameraFov.toFixed(1)}°`;
  const n = fovMotion.estimates.length;
  ui.fovNote.textContent =
    fovSource === 'motion'
      ? `Measured from camera motion${n ? ` (${n} turns)` : ' (saved)'}.`
      : fovSource === 'manual'
        ? 'Set by hand; turns are still measured below but not applied. Tap Auto to use them.'
        : 'Default. Measured automatically as you turn the phone between pauses.';
  ui.fovAuto.disabled = fovSource !== 'manual';
  if (!n) {
    ui.fovTurns.textContent = 'Turns measured this session: none yet.';
  } else {
    const list = fovMotion.estimates.map((e) => `${e.toFixed(1)}°`).join(', ');
    const med = fovMotion.fov;
    const summary = med === null ? 'need 3 to use' : `median ${med.toFixed(1)}°, spread ±${fovMotion.spread.toFixed(1)}°`;
    ui.fovTurns.textContent = `Turns measured this session: ${list} (${summary}).`;
  }
  updateFovDiag();
}

/** Live diagnostics for FOV-from-motion: what each pause was rejected for. */
function updateFovDiag(): void {
  const st = fovMotion.stats;
  const m = st.lastMatch;
  const match = m ? ` · last match ${m.fov.toFixed(1)}°, ncc ${m.ncc.toFixed(2)}, sharp ${m.sharpness.toFixed(1)}` : '';
  const sensor = orientation.relativeScreenQ() ? `${fovMotion.speed.toFixed(1)}°/s` : 'no gyro';
  const cam = camera.active ? '' : ' · no camera';
  ui.fovDiag.textContent =
    `Motion: ${sensor}${cam} · pauses ${st.pauses} · featureless ${st.featureless} (texture ${st.lastTexture.toFixed(1)}) · ` +
    `turn too small ${st.turnTooSmall} / too big ${st.turnTooBig} (last ${st.lastTurn.toFixed(0)}°) · no match ${st.noMatch} · used ${st.accepted}${match}`;
}
setInterval(() => {
  if (!ui.settings.hidden && ui.settings.classList.contains('debug-on')) updateFovDiag();
}, 250);

// ---------- Start / permissions ----------

let started = false;

/**
 * Start sensors, camera and location. From the Start button (a user gesture) it also asks
 * for motion access, which iOS only allows from a tap. Without a gesture (permissions
 * already granted), motion listeners start directly; if iOS then sends no motion events,
 * the Start screen comes back with a one-tap prompt for motion only.
 */
async function begin(fromTap: boolean): Promise<void> {
  const problems: string[] = [];
  if (fromTap) {
    const orientOk = await orientation.requestPermission();
    if (!orientOk) problems.push('Motion access denied: drag the view to look around.');
  }
  orientation.start();

  if (!started) {
    started = true;
    // Don't wait for the camera: an unanswered or denied prompt must not hold the Start screen.
    camera.start().catch(() => toast('No camera: paths are drawn over a plain sky.', 6000));
    watchLocation(
      (f) => {
        place = f;
        savePlace(f);
        onPlaceChanged();
      },
      (msg) => {
        if (!place) toast(`${msg} The sun's position needs your location.`, 6000);
      },
    );
  }

  requestWakeLock();
  ui.start.hidden = true;
  if (problems.length) toast(problems.join(' '), 6000);

  setTimeout(() => {
    if (orientation.kind !== 'none') return;
    if (!fromTap && orientation.needsTap()) {
      // iOS: motion needs a tap on every visit.
      ui.startMsg.textContent = 'Tap to turn on motion.';
      ui.startBtn.textContent = 'Continue';
      ui.startBtn.disabled = false;
      ui.start.hidden = false;
    } else {
      // Desktop browsers often have no orientation sensor even when permission "succeeds".
      orientation.useDrag();
      toast('No motion sensor found: drag the view to look around.', 5000);
    }
  }, 1500);
}

ui.startBtn.addEventListener('click', () => {
  ui.startBtn.disabled = true;
  begin(true);
});

/** Skip the Start screen when camera and location were already allowed on an earlier visit. */
async function autoStart(): Promise<void> {
  try {
    const q = (name: string) => navigator.permissions.query({ name: name as PermissionName }).then((r) => r.state);
    const [cam, geo] = await Promise.all([q('camera'), q('geolocation')]);
    if (cam === 'granted' && geo === 'granted') await begin(false);
  } catch {
    /* Permissions API missing or doesn't know "camera": keep the Start screen */
  }
}

async function requestWakeLock(): Promise<void> {
  const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<unknown> } };
  try {
    await nav.wakeLock?.request('screen');
  } catch {
    /* not supported or refused */
  }
}
// The wake lock is released when the page is hidden; take it again on return.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && ui.start.hidden) requestWakeLock();
});

function onPlaceChanged(): void {
  if (!place) return;
  orientation.setPlace(place);
  ensurePaths();
}

// ---------- Controls ----------

ui.date.addEventListener('change', () => {
  const [y, m, d] = ui.date.value.split('-').map(Number);
  if (!y) return;
  live = false;
  selected = new Date(y, m - 1, d, selected.getHours(), selected.getMinutes());
  afterDateChange();
});
ui.time.addEventListener('change', () => {
  const [h, min] = ui.time.value.split(':').map(Number);
  if (Number.isNaN(h)) return;
  live = false;
  selected = new Date(selected.getFullYear(), selected.getMonth(), selected.getDate(), h, min);
  afterDateChange();
});
ui.now.addEventListener('click', () => {
  live = true;
  selected = new Date();
  afterDateChange();
});

let lastYear = selected.getFullYear();
function afterDateChange(): void {
  syncDateInputs();
  ensurePaths();
  if (selected.getFullYear() !== lastYear) {
    lastYear = selected.getFullYear();
    setupSliders();
  }
}

function setMeasuring(on: boolean): void {
  measuring = on;
  ui.measure.hidden = !measuring;
  ui.measureBtn.classList.toggle('on', measuring);
  if (measuring) updateMeasureUi();
}
ui.measureBtn.addEventListener('click', () => setMeasuring(!measuring));
ui.sliderA.addEventListener('input', scheduleMeasureUi);
ui.sliderB.addEventListener('input', scheduleMeasureUi);
ui.addB.addEventListener('click', () => {
  useB = true;
  updateMeasureUi();
});
ui.removeB.addEventListener('click', () => {
  useB = false;
  updateMeasureUi();
});

ui.freezeBtn.addEventListener('click', () => {
  if (frozen) {
    frozen = null;
    resetZoom();
  } else {
    const q = orientation.screenQ();
    const image = camera.snapshot();
    const frame = camera.frame() ?? virtualFrame();
    if (!q) {
      toast('No orientation yet; nothing to freeze.');
      return;
    }
    frozen = { image: image ?? document.createElement('canvas'), screenQ: q, frame, diag: collectDiag(q, frame) };
    if (!image) frozen.image.width = 0;
  }
  orientation.dragPaused = !!frozen;
  ui.freezeBtn.classList.toggle('on', !!frozen);
  ui.freezeBtn.lastChild!.textContent = frozen ? 'Frozen' : 'Freeze'; // the text after the icon
});

ui.settingsBtn.addEventListener('click', () => {
  ui.settings.hidden = false;
  updateFovUi();
  ui.diag.textContent = `Orientation: ${orientation.kind} · declination ${orientation.declinationDeg.toFixed(1)}° · ${camera.frame() ? `video ${camera.frame()!.w}×${camera.frame()!.h}` : 'no camera'}`;
});
// Diagnostics in Settings are off unless asked for; the choice is remembered.
const DEBUG_KEY = 'sunshine.debug';
const debugToggle = document.getElementById('debugToggle') as HTMLElement & { selected: boolean };
debugToggle.selected = localStorage.getItem(DEBUG_KEY) === '1';
ui.settings.classList.toggle('debug-on', debugToggle.selected);
debugToggle.addEventListener('change', () => {
  ui.settings.classList.toggle('debug-on', debugToggle.selected);
  localStorage.setItem(DEBUG_KEY, debugToggle.selected ? '1' : '0');
});
ui.closeSettings.addEventListener('click', () => (ui.settings.hidden = true));
const about = document.getElementById('about')!;
document.getElementById('version')!.textContent = version;
document.getElementById('aboutBtn')!.addEventListener('click', () => {
  ui.settings.hidden = true;
  about.hidden = false;
});
document.getElementById('closeAbout')!.addEventListener('click', () => (about.hidden = true));
ui.fov.addEventListener('input', () => {
  const v = Number(ui.fov.value);
  cameraFov = v;
  fovSource = 'manual';
  saveFov(v, 'manual');
  updateFovUi();
});
ui.fovAuto.addEventListener('click', () => {
  // Back to automatic: default until turns agree; any turns already measured apply at once.
  localStorage.removeItem(FOV_KEY);
  fovSource = 'default';
  cameraFov = DEFAULT_FOV;
  fovMotion.onEstimate?.(0, fovMotion.estimates.length);
  updateFovUi();
});
ui.toast.addEventListener('click', () => (ui.toast.hidden = true));

// ---------- Sun lock: switch and offset ----------

ui.lock.addEventListener('click', () => {
  lock.setOn(!lock.on);
  seenSun = null;
  detectTick();
});
ui.offsetReset.addEventListener('click', () => lock.reset());

/** Degrees the compass is turned by: "+12.4°" is clockwise. */
function fmtOffset(deg: number): string {
  const v = Math.abs(deg).toFixed(1);
  return `${v === '0.0' ? '' : deg > 0 ? '+' : '−'}${v}°`;
}

let lockUiKey = '';
function updateLockUi(): void {
  const offset = lock.on || lock.corrected ? fmtOffset(lock.offsetDeg) : '';
  const key = `${lock.on} ${lock.corrected} ${offset}`;
  if (key === lockUiKey) return;
  lockUiKey = key;
  ui.lock.classList.toggle('is-on', lock.on);
  const text = lock.on ? 'Sun lock is on: tap to turn off and keep the offset' : 'Sun lock is off: tap to align the compass to the sun';
  ui.lock.setAttribute('aria-label', text);
  ui.lock.title = text;
  ui.offset.textContent = offset;
  ui.offsetReset.hidden = lock.on || !lock.corrected;
}

/** Why the lock has nothing to follow, or '' while it is off or sees the sun. */
function lockStatus(): string {
  if (!lock.on) return '';
  if (frozen) return 'Sun lock is paused while frozen';
  if (!camera.active) return 'Camera is off';
  if (lock.tracking()) return '';
  return sunTooLow ? 'Sun is below the horizon' : 'Looking for the sun…';
}

// ---------- Sun lock: detection ----------

const det = document.createElement('canvas');
const detCtx = det.getContext('2d', { willReadFrequently: true })!;
let lum: Uint8Array | undefined;
let sunTooLow = false;

/** Video pixel → unit vector in camera coordinates. */
function cameraRay(x: number, y: number, frame: Frame): Vec3 {
  return unproject([0, 0, 0, 1], [x, y], frame, cameraFov);
}

function detectTick(): void {
  if (!lock.on || frozen || !place || !camera.active) return;
  const now = new Date();
  const sun = sunPosition(place, now);
  sunTooLow = sun.alt < -0.5;
  if (sunTooLow) return;
  const screenQ = orientation.screenQ();
  const frame = camera.frame();
  if (!screenQ || !frame) return;
  if (orientation.angularSpeed() > 25) return; // video and sensors drift apart while turning
  const sunDir = dirFromAzAlt(sun.az, sun.alt);

  const k = 240 / Math.max(frame.w, frame.h);
  const w = Math.round(frame.w * k);
  const h = Math.round(frame.h * k);
  if (det.width !== w || det.height !== h) {
    det.width = w;
    det.height = h;
  }
  detCtx.drawImage(video, 0, 0, w, h);
  lum = luminance(detCtx.getImageData(0, 0, w, h).data, lum);

  const perDeg = focalPx({ w, h }, cameraFov) * DEG; // pixels per degree at the centre
  const blob = findBrightest(lum, w, h, 6 * perDeg, perDeg, (x, y) =>
    lock.plausible(screenQ, cameraRay(x / k, y / k, frame), sunDir),
  );
  logDetection({
    sunAz: sun.az,
    sunAlt: sun.alt,
    tracking: lock.tracking(),
    speed: orientation.angularSpeed(),
    frame,
    predicted: project(correctedQ(screenQ, lock.correction), sunDir, frame, cameraFov),
    blob: blob && { ...blob, x: blob.x / k, y: blob.y / k, radius: blob.radius / k },
  });
  if (!blob) return;

  // The sighting is a camera ray tied to that moment's raw orientation, so it can be
  // redrawn each frame under the current correction.
  const ray = cameraRay(blob.x / k, blob.y / k, frame);
  lock.add(screenQ, sunDir, ray);
  seenSun = { t: performance.now(), screenQ, ray };
}
let seenSun: { t: number; screenQ: Quat; ray: Vec3 } | null = null;

// The last few detection attempts, for diagnostics (positions in video-frame pixels).
const detections: object[] = [];
function logDetection(d: object): void {
  detections.push({ t: performance.now(), ...d });
  if (detections.length > 40) detections.shift();
}
setInterval(detectTick, 100);

// ---------- Field of view from motion ----------

const fovCanvas = document.createElement('canvas');
const fovCtx = fovCanvas.getContext('2d', { willReadFrequently: true })!;

function grabGray() {
  const frame = camera.frame();
  if (!frame) return null;
  const k = 160 / Math.max(frame.w, frame.h);
  const w = Math.round(frame.w * k);
  const h = Math.round(frame.h * k);
  if (fovCanvas.width !== w || fovCanvas.height !== h) {
    fovCanvas.width = w;
    fovCanvas.height = h;
  }
  fovCtx.drawImage(video, 0, 0, w, h);
  return toGray(fovCtx.getImageData(0, 0, w, h).data, w, h);
}

fovMotion.onEstimate = () => {
  if (!ui.settings.hidden) updateFovUi();
  const fov = fovMotion.fov;
  if (fov === null || fovMotion.spread > 2 || fovSource === 'manual') return;
  const first = fovSource !== 'motion';
  fovSource = 'motion';
  cameraFov = fov;
  saveFov(fov, 'motion');
  if (first) toast(`Camera field of view measured: ${fov.toFixed(1)}°`);
  if (!ui.settings.hidden) updateFovUi();
};

setInterval(() => {
  if (frozen || !camera.active) return;
  fovMotion.tick(performance.now(), orientation.relativeScreenQ(), orientation.relativeSpeed(), grabGray);
}, 100);

// ---------- Panel boxes (labels slide under them) ----------

// Measured only when the panels change size, not every frame: reading layout each frame is costly.
let panelBoxCache: { x0: number; y0: number; x1: number; y1: number }[] | null = null;
const panelEls = [document.getElementById('info')!, document.getElementById('bottom')!];
const panelObserver = new ResizeObserver(() => (panelBoxCache = null));
panelEls.forEach((el) => panelObserver.observe(el));
window.addEventListener('resize', () => (panelBoxCache = null));

function panelBoxes(): { x0: number; y0: number; x1: number; y1: number }[] {
  if (!panelBoxCache) {
    panelBoxCache = [];
    for (const el of panelEls) {
      const r = el.getBoundingClientRect();
      if (r.width) panelBoxCache.push({ x0: r.left, y0: r.top, x1: r.right, y1: r.bottom });
    }
  }
  return panelBoxCache;
}

// ---------- Diagnostics file ----------

/** Everything needed to work out afterwards why the overlay and the picture disagree. */
function collectDiag(screenQ: Quat, frame: Frame): object {
  const now = performance.now();
  const sun = place ? sunPosition(place, new Date()) : null;
  const q = correctedQ(screenQ, lock.correction);
  return {
    time: new Date().toISOString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    perfNow: now,
    place,
    selected: selected.toISOString(),
    live,
    sun,
    sunPredictedPx: sun ? project(q, dirFromAzAlt(sun.az, sun.alt), frame, cameraFov) : null,
    frame,
    display: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
    cover: coverFit(frame, window.innerWidth, window.innerHeight),
    screenQ,
    correctedQ: q,
    lock: lock.snapshot(now),
    orientation: orientation.snapshot(),
    fov: { value: cameraFov, source: fovSource, motion: { estimates: fovMotion.estimates, stats: fovMotion.stats } },
    detections: detections.map((d) => ({ ...d, ageMs: now - (d as { t: number }).t })),
    camera: cameraInfo(),
  };
}

function cameraInfo(): object | null {
  const track = (camera.video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  if (!track) return null;
  return { label: track.label, settings: track.getSettings(), capabilities: track.getCapabilities?.() };
}

async function downloadDiag(): Promise<void> {
  if (!frozen) {
    toast('Freeze the view first, then download.');
    return;
  }
  const data = {
    app: 'sunshine',
    version,
    userAgent: navigator.userAgent,
    ...frozen.diag,
    zoom: { ...zoom },
    // The camera picture as captured, and the screen as drawn over it.
    rawFrame: frozen.image.width ? frozen.image.toDataURL('image/jpeg', 0.92) : null,
    screen: canvas.toDataURL('image/jpeg', 0.85),
  };
  const name = `sunshine-diag-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch {
      /* cancelled or refused: fall back to a download */
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
document.getElementById('diagDownload')!.addEventListener('click', () => void downloadDiag());

// ---------- Dragging paths ----------

// A and B can be dragged straight on the view; grabbing today's path starts A there.
const GRAB_PX = 26;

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

/** Which line a touch at (x, y) grabs, if any. */
function lineAt(x: number, y: number): 'a' | 'b' | 'main' | null {
  const v = lastView;
  if (!v || !place) return null;
  const cands: ['a' | 'b' | 'main', PathPoint[] | null][] = [];
  if (measuring) {
    cands.push(['a', measurePath(Number(ui.sliderA.value), pick.a)]);
    if (useB) cands.push(['b', measurePath(Number(ui.sliderB.value), pick.b)]);
  }
  cands.push(['main', paths?.main ?? null]);
  let best: 'a' | 'b' | 'main' | null = null;
  let bestD = GRAB_PX;
  for (const [name, pts] of cands) {
    if (!pts) continue;
    const d = distToPath(v, pts, x, y);
    if (d < bestD) [best, bestD] = [name, d];
  }
  return best;
}

/** Slider value whose path runs through display point (x, y). */
function sliderAt(x: number, y: number): number | null {
  const v = lastView;
  if (!v || !place) return null;
  const px: [number, number] = [(x - v.cover.ox) / v.cover.scale, (y - v.cover.oy) / v.cover.scale];
  const { az, alt } = azAltFromDir(unproject(v.q, px, v.frame, v.fov));
  const t = ensureDeclTable();
  const lo = Math.min(...t);
  const hi = Math.max(...t);
  const dec = declinationAt(place.lat, az, alt);
  return Math.max(0, Math.min(SLIDER_MAX, ((dec - lo) / (hi - lo)) * SLIDER_MAX));
}

function enableLineDrag(el: HTMLElement): void {
  let drag: { id: number; slider: Slider } | null = null;
  const move = (x: number, y: number) => {
    const val = drag && sliderAt(x, y);
    if (!drag || val === null) return;
    drag.slider.value = Math.round(val);
    scheduleMeasureUi();
  };
  el.addEventListener(
    'pointerdown',
    (e) => {
      if (drag) {
        e.stopImmediatePropagation(); // one line at a time; ignore extra fingers
        return;
      }
      const hit = lineAt(e.clientX, e.clientY);
      if (!hit) return;
      e.stopImmediatePropagation();
      if (hit === 'main') {
        if (!measuring) setMeasuring(true);
        drag = { id: e.pointerId, slider: ui.sliderA };
      } else {
        drag = { id: e.pointerId, slider: hit === 'a' ? ui.sliderA : ui.sliderB };
      }
      el.setPointerCapture(e.pointerId);
      el.style.cursor = 'grabbing';
      move(e.clientX, e.clientY);
    },
    { capture: true },
  );
  el.addEventListener('pointermove', (e) => {
    if (drag?.id === e.pointerId) move(e.clientX, e.clientY);
    else if (!drag && e.pointerType === 'mouse' && e.buttons === 0) el.style.cursor = lineAt(e.clientX, e.clientY) ? 'grab' : '';
  });
  const end = (e: PointerEvent) => {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    el.style.cursor = '';
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

// ---------- Zoom (frozen view only) ----------

// Display-space transform p → p·z + t, applied on top of the cover fit.
const zoom = { z: 1, tx: 0, ty: 0 };
const MAX_ZOOM = 8;

function resetZoom(): void {
  zoom.z = 1;
  zoom.tx = zoom.ty = 0;
}

function zoomed(c: Cover): Cover {
  return { scale: c.scale * zoom.z, ox: c.ox * zoom.z + zoom.tx, oy: c.oy * zoom.z + zoom.ty };
}

/** Scale by k about display point (mx, my), then move by (dx, dy); keep the screen covered. */
function zoomBy(k: number, mx: number, my: number, dx = 0, dy = 0): void {
  const z = Math.max(1, Math.min(MAX_ZOOM, zoom.z * k));
  k = z / zoom.z;
  zoom.z = z;
  zoom.tx = k * (zoom.tx - mx) + mx + dx;
  zoom.ty = k * (zoom.ty - my) + my + dy;
  const w = window.innerWidth;
  const h = window.innerHeight;
  zoom.tx = Math.min(0, Math.max(w - w * z, zoom.tx));
  zoom.ty = Math.min(0, Math.max(h - h * z, zoom.ty));
}

function enableZoom(el: HTMLElement): void {
  const pts = new Map<number, { x: number; y: number }>();
  const pinch = () => {
    const [a, b] = [...pts.values()];
    return { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
  };
  el.addEventListener('pointerdown', (e) => {
    if (!frozen) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  });
  el.addEventListener('pointermove', (e) => {
    if (!frozen || !pts.has(e.pointerId)) return;
    if (pts.size === 2) {
      const before = pinch();
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const after = pinch();
      if (before.d > 0) zoomBy(after.d / before.d, before.mx, before.my, after.mx - before.mx, after.my - before.my);
    } else if (pts.size === 1) {
      // One finger pans the zoomed picture.
      const last = pts.get(e.pointerId)!;
      zoomBy(1, 0, 0, e.clientX - last.x, e.clientY - last.y);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
  });
  const up = (e: PointerEvent) => pts.delete(e.pointerId);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  // Trackpad pinch and ctrl/⌘-scroll arrive as wheel events.
  el.addEventListener(
    'wheel',
    (e) => {
      if (!frozen) return;
      e.preventDefault();
      zoomBy(Math.exp(-e.deltaY / 200), e.clientX, e.clientY);
    },
    { passive: false },
  );
}

// ---------- Render loop ----------

// The sun moves 1/240° per second: computing it once a second is plenty for drawing.
let sunCache: { key: string; pos: { az: number; alt: number } } | null = null;
function sunAt(p: Fix, t: Date): { az: number; alt: number } {
  const key = `${placeKey()}|${Math.floor(t.getTime() / 1000)}`;
  if (sunCache?.key !== key) sunCache = { key, pos: sunPosition(p, t) };
  return sunCache.pos;
}

function virtualFrame(): Frame {
  return { w: window.innerWidth, h: window.innerHeight };
}

function resize(): void {
  // 2× is as sharp as the eye needs for thin lines; 3× screens would draw 2.25× the pixels.
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(window.innerHeight * dpr);
}
window.addEventListener('resize', resize);
resize();

let lastMinute = -1;
const labelLayout = new LabelLayout();
function frameLoop(): void {
  requestAnimationFrame(frameLoop);
  const dw = window.innerWidth;
  const dh = window.innerHeight;
  const dpr = canvas.width / dw;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, dw, dh);

  if (live) {
    const now = new Date();
    if (now.getMinutes() !== lastMinute) {
      lastMinute = now.getMinutes();
      const dayChanged = !sameDay(dayOf(now), dayOf(selected));
      selected = now;
      syncDateInputs();
      if (dayChanged) afterDateChange();
    } else {
      selected = now;
    }
  }

  const frame = frozen?.frame ?? camera.frame() ?? virtualFrame();
  const cover = zoomed(coverFit(frame, dw, dh));
  if (frozen && frozen.image.width) {
    ctx.drawImage(frozen.image, cover.ox, cover.oy, frame.w * cover.scale, frame.h * cover.scale);
  } else if (frozen) {
    ctx.fillStyle = '#1d3d63';
    ctx.fillRect(0, 0, dw, dh);
  }

  const screenQ = frozen?.screenQ ?? orientation.screenQ();
  updateLockUi();

  if (!screenQ || !place) {
    ui.heading.textContent = !place ? 'Waiting for location…' : 'Waiting for orientation…';
    return;
  }
  ensurePaths();
  const q = correctedQ(screenQ, lock.correction);
  const view: View = { q, frame, fov: cameraFov, cover, dw, dh };
  lastView = view;

  const status = lockStatus();
  if (ui.heading.textContent !== status) ui.heading.textContent = status;

  drawCompass(ctx, view);
  const layers: PathLayer[] = [];
  const addPath = (pts: PathPoint[], style: PathStyle) => {
    drawPath(ctx, view, pts, style);
    layers.push({ pts, style });
  };
  const mainDay = dayOf(selected);
  const today = sameDay(mainDay, dayOf(new Date()));
  let mainName = today ? 'Today' : fmtDay(mainDay);
  const legend: LegendItem[] = [];
  if (paths) {
    // Within a few days of a solstice the paths coincide: draw one line and say so in the legend.
    const near = (d: Day) => Math.abs(new Date(d.y, d.m, d.d).getTime() - new Date(mainDay.y, mainDay.m, mainDay.d).getTime()) <= 3 * 86400000;
    const solstice = { width: 1.5, dash: [7, 6], hours: true, riseSet: true, hourPriority: 30 };
    if (near(paths.juneDay)) mainName += ` ≈ Jun ${paths.juneDay.d} solstice`;
    else {
      addPath(paths.june, { ...solstice, color: COLORS.june });
      legend.push({ color: COLORS.june, dashed: true, text: `Jun ${paths.juneDay.d}` });
    }
    if (near(paths.decDay)) mainName += ` ≈ Dec ${paths.decDay.d} solstice`;
    else {
      addPath(paths.december, { ...solstice, color: COLORS.december });
      legend.push({ color: COLORS.december, dashed: true, text: `Dec ${paths.decDay.d}` });
    }
  }
  if (measuring) {
    const va = Number(ui.sliderA.value);
    const a = measurePath(va, pick.a);
    if (a) {
      addPath(a, { color: COLORS.a, width: 2.5, hours: true, riseSet: true, hourPriority: 40 });
      legend.push({ color: COLORS.a, text: `A · ${legendDates(va)}` });
    }
    if (useB) {
      const vb = Number(ui.sliderB.value);
      const b = measurePath(vb, pick.b);
      if (b) {
        addPath(b, { color: COLORS.b, width: 2.5, hours: true, riseSet: true, hourPriority: 40 });
        legend.push({ color: COLORS.b, text: `B · ${legendDates(vb)}` });
      }
    }
  }
  if (paths) {
    addPath(paths.main, { color: COLORS.main, width: 3, hours: true, riseSet: true });
    legend.unshift({ color: COLORS.main, text: mainName });
  }
  renderLegend(legend);
  const [sunAz, sunAlt] = sunAzAlt(place, selected);
  drawSun(ctx, view, sunAz, sunAlt);
  // While the lock is on and sees the sun, a ring marks where it is.
  if (lock.on && seenSun && !frozen && performance.now() - seenSun.t < 500) {
    drawSeenSun(ctx, view, rotate(correctedQ(seenSun.screenQ, lock.correction), seenSun.ray));
  }
  labelLayout.update(ctx, view, layers, { az: sunAz, alt: sunAlt });
  labelLayout.draw(ctx, view, panelBoxes());
}

function sunAzAlt(p: Fix, t: Date): [number, number] {
  const s = sunAt(p, t);
  return [s.az, s.alt];
}

// ---------- Legend ----------

const COLORS = { main: '#ffd23f', june: '#ff9d5c', december: '#8fd0ff', a: '#ff6ad5', b: '#5fffe0' };

interface LegendItem {
  color: string;
  text: string;
  dashed?: boolean;
}

let legendKey = '';
function renderLegend(items: LegendItem[]): void {
  const key = JSON.stringify(items);
  if (key === legendKey) return;
  legendKey = key;
  ui.legend.replaceChildren(
    ...items.map((it) => {
      const row = document.createElement('span');
      row.className = 'item';
      const sw = document.createElement('i');
      sw.className = it.dashed ? 'swatch dashed' : 'swatch';
      sw.style.color = it.color;
      row.append(sw, document.createTextNode(it.text));
      return row;
    }),
  );
}

// ---------- Init ----------

syncDateInputs();
setupSliders();
updateFovUi();
enableLineDrag(canvas); // first, so a touch on a line isn't also a pan or a look-around
orientation.enableDrag(canvas);
enableZoom(canvas);
if (place) onPlaceChanged();
requestAnimationFrame(frameLoop);
autoStart();

// Exposed for debugging in the console.
(window as unknown as { sunshine: unknown }).sunshine = { orientation, lock, camera, fovMotion, unproject };
