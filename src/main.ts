import { version } from '../package.json';
import { fillIcons } from './md';
import { Day, PathPoint, dayOf, placeKey, solstices, sunPath, sunPosition } from './astro';
import { Camera, FrameReader } from './camera';
import { Frame, correctedQ, coverFit, focalPx, project, unproject } from './camera-model';
import { cameraInfo, saveDiag } from './diag';
import { $, Slider } from './dom';
import { FovFromMotion, toGray } from './fovmotion';
import { Info, SOLSTICE, Track } from './info';
import { Measure } from './measure';
import { DEG, Quat, Vec3, dirFromAzAlt } from './quat';
import { Box, COLORS, LabelLayout, PathLayer, PathStyle, View, drawCompass, drawPath, drawSeenSun, drawSun, drawSunTime, fmtTime } from './render';
import { Fix, Orientation, savePlace, savedPlace, watchLocation } from './sensors';
import { SunLock, findBrightest, luminance } from './sunlock';
import { SunDrag } from './sundrag';
import { Zoom } from './zoom';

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
  freezeBtn: $<HTMLButtonElement>('freezeBtn'),
  settingsBtn: $<HTMLButtonElement>('settingsBtn'),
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
let time = new Date(); // of the view: the current time, updated every frame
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
let tracks: Track[] = []; // the paths last drawn, for the Sun data table
let lastView: View | null = null; // the view last drawn, for hit-testing touches
const zoom = new Zoom(); // of the frozen view
const measure = new Measure({
  place: () => place,
  now: () => time,
  view: () => lastView,
  mainPath: () => paths?.main ?? null,
});

let shownSun: { az: number; alt: number } | null = null; // where the sun was last drawn
const sunDrag = new SunDrag({ view: () => lastView, path: () => paths?.main ?? null, sun: () => shownSun });

// ---------- Helpers ----------

let toastTimer = 0;
function toast(msg: string, ms = 4000): void {
  ui.toast.textContent = msg;
  ui.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (ui.toast.hidden = true), ms);
}

function ensurePaths(): void {
  if (!place) return;
  const day = dayOf(time);
  const key = `${placeKey(place)}|${day.y}-${day.m}-${day.d}`;
  if (paths?.key === key) return;
  const s = solstices(day.y);
  const juneDay = dayOf(s.june);
  const decDay = dayOf(s.december);
  paths = { key, main: sunPath(place, day), june: sunPath(place, juneDay), december: sunPath(place, decDay), juneDay, decDay };
}

// ---------- UI updates ----------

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

const noCamera = () => toast('No camera: paths are drawn over a plain sky.', 6000);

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
    camera.start().catch(noCamera);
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
  try {
    await navigator.wakeLock?.request('screen');
  } catch {
    /* not supported or refused */
  }
}
// The wake lock is released when the page is hidden, and phones may stop the camera: take both back on return.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (ui.start.hidden) requestWakeLock();
  if (started) camera.resume().catch(noCamera);
});

function onPlaceChanged(): void {
  if (!place) return;
  orientation.setPlace(place);
  ensurePaths();
}

// ---------- Controls ----------

ui.freezeBtn.addEventListener('click', () => {
  if (frozen) {
    frozen = null;
    zoom.reset();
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
  labelFreeze();
});
function labelFreeze(): void {
  const text = frozen ? 'Unfreeze the view' : 'Freeze the view';
  ui.freezeBtn.setAttribute('aria-label', text);
  ui.freezeBtn.title = text;
  ui.freezeBtn.querySelector<HTMLElement>('md-icon')!.dataset.icon = frozen ? 'play' : 'pause';
  fillIcons(ui.freezeBtn);
}
labelFreeze();

const about = $('about');
const info = new Info(() => place, () => tracks);
$('infoBtn').addEventListener('click', () => {
  ui.settings.hidden = true;
  about.hidden = true;
  info.open();
});
$('closeInfo').addEventListener('click', () => info.close());

ui.settingsBtn.addEventListener('click', () => {
  info.close();
  about.hidden = true;
  ui.settings.hidden = false;
  updateFovUi();
  ui.diag.textContent = `Orientation: ${orientation.kind} · declination ${orientation.declinationDeg.toFixed(1)}° · ${camera.frame() ? `video ${camera.frame()!.w}×${camera.frame()!.h}` : 'no camera'}`;
});
// Diagnostics in Settings are off unless asked for; the choice is remembered.
const DEBUG_KEY = 'sunshine.debug';
const debugToggle = $<HTMLElement & { selected: boolean }>('debugToggle');
debugToggle.selected = localStorage.getItem(DEBUG_KEY) === '1';
ui.settings.classList.toggle('debug-on', debugToggle.selected);
debugToggle.addEventListener('change', () => {
  ui.settings.classList.toggle('debug-on', debugToggle.selected);
  localStorage.setItem(DEBUG_KEY, debugToggle.selected ? '1' : '0');
});
ui.closeSettings.addEventListener('click', () => (ui.settings.hidden = true));
$('version').textContent = version;
$('aboutBtn').addEventListener('click', () => {
  ui.settings.hidden = true;
  about.hidden = false;
});
$('closeAbout').addEventListener('click', () => (about.hidden = true));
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
  fovMotion.onEstimate?.();
  updateFovUi();
});
ui.toast.addEventListener('click', () => (ui.toast.hidden = true));

// ---------- Sun lock: switch and offset ----------

ui.lock.addEventListener('click', () => {
  lock.setOn(!lock.on);
  detectTick();
});
ui.offsetReset.addEventListener('click', () => lock.reset());
$('sunTimeReset').addEventListener('click', () => sunDrag.reset());

/** Degrees the compass is turned by: "+12.4°" is clockwise. */
function fmtOffset(deg: number): string {
  const v = Math.abs(deg).toFixed(1);
  return `${v === '0.0' ? '' : deg > 0 ? '+' : '−'}${v}°`;
}

let lockUiKey = '';
function updateLockUi(): void {
  const offset = lock.on || lock.corrected ? fmtOffset(lock.offsetDeg) : '';
  const canLock = camera.active;
  const key = `${canLock} ${lock.on} ${lock.corrected} ${offset}`;
  if (key === lockUiKey) return;
  lockUiKey = key;
  ui.lock.hidden = !canLock; // nothing to see the sun with
  ui.lock.classList.toggle('on', lock.on);
  const text = lock.on ? 'Sun lock is on: tap to turn off and keep the offset' : 'Sun lock is off: tap to align the compass to the sun';
  ui.lock.setAttribute('aria-label', text);
  ui.lock.title = text;
  ui.offset.textContent = offset;
  ui.offsetReset.hidden = (lock.on && canLock) || !lock.corrected;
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

const detReader = new FrameReader(camera, 240);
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

  const small = detReader.read();
  if (!small) return;
  const { w, h, k } = small;
  lum = luminance(small.rgba, lum);

  const perDeg = focalPx({ w, h }, cameraFov) * DEG; // pixels per degree at the centre
  const predicted = project(lock.fittedQ(screenQ), sunDir, frame, cameraFov);
  const blob = findBrightest(
    lum,
    w,
    h,
    6 * perDeg,
    perDeg,
    (x, y) => lock.plausible(screenQ, cameraRay(x / k, y / k, frame), sunDir),
    lock.tracking() && predicted ? [predicted[0] * k, predicted[1] * k] : null,
  );
  logDetection({
    sunAz: sun.az,
    sunAlt: sun.alt,
    tracking: lock.tracking(),
    speed: orientation.angularSpeed(),
    frame,
    predicted,
    blob: blob && { ...blob, x: blob.x / k, y: blob.y / k, radius: blob.radius / k },
  });
  if (!blob) return;

  lock.add(screenQ, sunDir, cameraRay(blob.x / k, blob.y / k, frame), performance.now(), orientation.angularSpeed());
}

// The last few detection attempts, for diagnostics (positions in video-frame pixels).
const detections: object[] = [];
function logDetection(d: object): void {
  detections.push({ t: performance.now(), ...d });
  if (detections.length > 40) detections.shift();
}
setInterval(detectTick, 100);

// ---------- Field of view from motion ----------

const fovReader = new FrameReader(camera, 160);
const grabGray = () => {
  const small = fovReader.read();
  return small && toGray(small.rgba, small.w, small.h);
};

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
let panelBoxCache: Box[] | null = null;
const panelEls = [$('info'), $('bottom')];
const panelObserver = new ResizeObserver(() => (panelBoxCache = null));
panelEls.forEach((el) => panelObserver.observe(el));
window.addEventListener('resize', () => (panelBoxCache = null));

function panelBoxes(): Box[] {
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
    camera: cameraInfo(video),
  };
}

$('diagDownload').addEventListener('click', () => {
  if (!frozen) toast('Freeze the view first, then download.');
  else void saveDiag({ ...frozen.diag, zoom: { z: zoom.z, tx: zoom.tx, ty: zoom.ty } }, frozen.image, canvas);
});

// ---------- Render loop ----------

// The sun moves 1/240° per second: computing it once a second is plenty for drawing.
let sunCache: { key: string; pos: { az: number; alt: number } } | null = null;
function sunAt(p: Fix, t: Date): { az: number; alt: number } {
  const key = `${placeKey(p)}|${Math.floor(t.getTime() / 1000)}`;
  if (sunCache?.key !== key) sunCache = { key, pos: sunPosition(p, t) };
  return sunCache.pos;
}

function virtualFrame(): Frame {
  return { w: window.innerWidth, h: window.innerHeight };
}

/**
 * What the last drawn frame showed. A frame is redrawn only when one of these changes, to
 * save battery: anything new that affects the drawing must be added in frameLoop.
 */
let lastDrawn: unknown[] = [];

function resize(): void {
  lastDrawn = []; // resizing clears the canvas
  // 2× is as sharp as the eye needs for thin lines; 3× screens would draw 2.25× the pixels.
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(window.innerHeight * dpr);
}
window.addEventListener('resize', resize);
resize();

let sliderYear = time.getFullYear();
const labelLayout = new LabelLayout();
function frameLoop(): void {
  requestAnimationFrame(frameLoop);
  const dw = window.innerWidth;
  const dh = window.innerHeight;

  time = new Date();
  if (time.getFullYear() !== sliderYear) {
    sliderYear = time.getFullYear();
    measure.resetSliders();
  }

  if (!frozen) lock.step();
  updateLockUi();
  // Without motion sensors the view stays put anyway: nothing to freeze.
  const canFreeze = orientation.sensing;
  if (ui.freezeBtn.hidden === canFreeze) ui.freezeBtn.hidden = !canFreeze;
  const screenQ = frozen?.screenQ ?? orientation.screenQ();
  if (!screenQ || !place) {
    ui.heading.textContent = !place ? 'Waiting for location…' : 'Waiting for orientation…';
    return;
  }
  const status = lockStatus();
  if (ui.heading.textContent !== status) ui.heading.textContent = status;

  ensurePaths();
  const frame = frozen?.frame ?? camera.frame() ?? virtualFrame();
  const cover = zoom.apply(coverFit(frame, dw, dh));
  const q = correctedQ(screenQ, lock.correction);
  const view: View = { q, frame, fov: cameraFov, cover, dw, dh };
  lastView = view;
  const today = dayOf(time);
  const picked = sunDrag.time;
  const sun = sunAt(place, picked ?? time);
  shownSun = sun;
  const pickedText = picked ? fmtTime(picked) : '';
  if ($('sunTime').textContent !== pickedText) $('sunTime').textContent = pickedText;
  // While the lock is on and sees the sun, a ring marks where it is.
  const ring = frozen ? null : lock.seen();
  const measured = measure.shown();
  const panels = panelBoxes();

  const drawn = [...q, frame.w, frame.h, cameraFov, cover.scale, cover.ox, cover.oy, dw, dh, today.d, sun, picked, paths, ...(ring ?? []), frozen, panels, ...measured];
  if (drawn.length === lastDrawn.length && drawn.every((x, i) => x === lastDrawn[i])) return;
  lastDrawn = drawn;

  const dpr = canvas.width / dw;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, dw, dh);
  if (frozen && frozen.image.width) {
    ctx.drawImage(frozen.image, cover.ox, cover.oy, frame.w * cover.scale, frame.h * cover.scale);
  } else if (frozen) {
    ctx.fillStyle = '#1d3d63';
    ctx.fillRect(0, 0, dw, dh);
  }

  drawCompass(ctx, view);
  const layers: PathLayer[] = [];
  tracks = [];
  const addPath = (pts: PathPoint[], style: PathStyle) => {
    drawPath(ctx, view, pts, style);
    layers.push({ pts, style });
  };
  let mainName = 'Today';
  const legend: LegendItem[] = [];
  if (paths) {
    // Within a few days of a solstice the paths coincide: draw one line and say so in the legend.
    const near = (d: Day) => Math.abs(new Date(d.y, d.m, d.d).getTime() - new Date(today.y, today.m, today.d).getTime()) <= 3 * 86400000;
    const solstice = { width: 1.5, dash: [7, 6], hourPriority: 30 };
    if (near(paths.juneDay)) mainName += ` ≈ Jun ${paths.juneDay.d} solstice`;
    else {
      addPath(paths.june, { ...solstice, color: COLORS.june });
      tracks.push({ name: SOLSTICE, color: COLORS.june, day: paths.juneDay, path: paths.june });
      legend.push({ color: COLORS.june, dashed: true, text: `Jun ${paths.juneDay.d}` });
    }
    if (near(paths.decDay)) mainName += ` ≈ Dec ${paths.decDay.d} solstice`;
    else {
      addPath(paths.december, { ...solstice, color: COLORS.december });
      tracks.push({ name: SOLSTICE, color: COLORS.december, day: paths.decDay, path: paths.december });
      legend.push({ color: COLORS.december, dashed: true, text: `Dec ${paths.decDay.d}` });
    }
  }
  for (const m of measured) {
    if (!m.path || !m.day) continue;
    addPath(m.path, { color: m.color, width: 2.5, hourPriority: 40 });
    tracks.push({ name: m.name, color: m.color, day: m.day, path: m.path });
    legend.push({ color: m.color, text: m.legend });
  }
  if (paths) {
    addPath(paths.main, { color: COLORS.main, width: 3 });
    legend.unshift({ color: COLORS.main, text: mainName });
    tracks.unshift({ name: 'Today', color: COLORS.main, day: today, path: paths.main });
  }
  renderLegend(legend);
  drawSun(ctx, view, sun.az, sun.alt);
  if (ring) drawSeenSun(ctx, view, ring);
  labelLayout.update(ctx, view, layers, sun);
  labelLayout.draw(ctx, view, panels);
  if (picked) drawSunTime(ctx, view, sun.az, sun.alt, picked);
}

// ---------- Legend ----------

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

measure.resetSliders();
updateFovUi();
sunDrag.enable(canvas); // before the line it lies on
measure.enableDrag(canvas); // then, so a touch on a line isn't also a pan or a look-around
orientation.enableDrag(canvas);
zoom.enable(canvas, () => !!frozen);
if (place) onPlaceChanged();
requestAnimationFrame(frameLoop);
autoStart();

// Exposed for debugging in the console.
(window as unknown as { sunshine: unknown }).sunshine = { orientation, lock, camera, fovMotion, unproject };
