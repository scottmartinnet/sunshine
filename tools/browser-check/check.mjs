// Runs the built page in headless Chrome with a simulated camera, date and place, and checks
// that the main features work. Screenshots go to the folder given (default: a new temporary
// one); with the date fixed, two runs of the same code give identical pictures.
//
//     npm run build && npm run check [-- folder]
//
// Needs Google Chrome; set CHROME to its path if it isn't in the usual macOS place.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preview } from 'vite';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const out = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'sunshine-check-'));
mkdirSync(out, { recursive: true });
const scene = readFileSync(new URL('scene.jpg', import.meta.url)).toString('base64');
const NOW = Date.UTC(2026, 11, 22, 18); // about solar noon at the place below: the sun is due south
const PLACE = { latitude: 46, longitude: -90, accuracy: 5 };

// Runs before the page's own code: a fixed clock, and a camera that shows the scene.
const fakes = `
  const RealDate = Date;
  window.Date = class extends RealDate {
    constructor(...a) { a.length ? super(...a) : super(${NOW}); }
    static now() { return ${NOW}; }
  };
  const clear = CanvasRenderingContext2D.prototype.clearRect;
  window.redraws = 0;
  CanvasRenderingContext2D.prototype.clearRect = function (...a) { window.redraws++; clear.apply(this, a); };
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => {
    window.cameraStarts = (window.cameraStarts ?? 0) + 1;
    const img = new Image();
    img.src = 'data:image/jpeg;base64,${scene}';
    await img.decode();
    const c = document.createElement('canvas');
    c.width = 1080;
    c.height = 1920;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    setInterval(() => g.drawImage(img, 0, 0), 60);
    return c.captureStream(15);
  };`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` · ${detail}`}`);
}

const profile = mkdtempSync(join(tmpdir(), 'sunshine-chrome-'));
const server = await preview({ preview: { port: 4199, host: 'localhost' }, logLevel: 'error' });
const url = server.resolvedUrls.local[0];
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
try {
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    try {
      port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
    } catch {
      /* not up yet */
    }
  }
  const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) pending.get(d.id)(d);
    else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((r) => (pending.set(++id, r), ws.send(JSON.stringify({ id, method, params }))));
  const run = async (expression) => {
    const { result } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  };
  /** Whether `expression` comes true within a few seconds: a busy computer draws frames late. */
  const until = async (expression, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await run(expression)) return true;
    return false;
  };
  const hidden = (el) => `document.getElementById('${el}').hidden`;
  const shot = async (name) => writeFileSync(join(out, `${name}.png`), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'));
  const click = async (el) => {
    await run(`document.getElementById('${el}').click()`);
    await sleep(300);
  };
  const look = async (az, el) => {
    await run(`Object.assign(sunshine.orientation.drag, { az: ${az}, el: ${el} }); 0`);
    await sleep(250);
  };
  const text = (el) => run(`document.getElementById('${el}').textContent`);
  const mouse = (type, x, y, buttons = 1) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setTimezoneOverride', { timezoneId: 'America/Chicago' });
  await send('Emulation.setLocaleOverride', { locale: 'en-US' });
  await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 800, deviceScaleFactor: 2, mobile: true });
  await send('Browser.grantPermissions', { origin: new URL(url).origin, permissions: ['geolocation', 'videoCapture'] });
  await send('Emulation.setGeolocationOverride', PLACE);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: fakes });
  await send('Page.navigate', { url });
  await sleep(2500);
  // No motion sensor here: use the drag view, which starts out looking south, 20° up.
  await run(`document.getElementById('start').hidden = true; sunshine.orientation.useDrag()`);
  await run(`document.getElementById('toast').hidden = true`);
  await sleep(300);
  check('camera running', await until(`sunshine.camera.active`));
  check('sun lock is offered', await until(`!${hidden('lock')}`));
  await shot('1-start');
  check('the view is reachable beside the toolbar', (await run(`document.elementFromPoint(20, 770).id`)) === 'overlay');

  await click('lock');
  // Wait for it to take hold and stop gliding: the same offset for a second.
  for (let last = '', same = 0, i = 0; same < 10 && i < 100; i++) {
    await sleep(100);
    const now = await text('offset');
    same = now === last && now !== '' && now !== '0.0°' ? same + 1 : 0;
    last = now;
  }
  const offset = await text('offset');
  check('sun lock finds the sun', /^−[89]\.\d°$/.test(offset), offset);
  await run(`document.getElementById('toast').hidden = true`);
  await shot('2-lock-on');
  await click('lock');
  check('offset stays when the lock is off', (await until(`!${hidden('offsetReset')}`)) && (await text('offset')) === offset, await text('offset'));
  await shot('3-lock-off');
  check('no Freeze without motion sensors', await run(hidden('freezeBtn')));
  await run(`window.dispatchEvent(new DeviceOrientationEvent('deviceorientationabsolute', { alpha: 180, beta: 110, gamma: 0, absolute: true })); 0`);
  check('Freeze appears with them', await until(`!${hidden('freezeBtn')}`));
  await run(`sunshine.orientation.kind = 'drag'; 0`);
  await click('freezeBtn');
  check('Freeze switches on and shows play', await run(`!!document.querySelector('#freezeBtn md-icon[data-icon=play] svg') && document.getElementById('freezeBtn').classList.contains('on')`));
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 200, y: 400, deltaX: 0, deltaY: -140 });
  await sleep(300);
  await shot('4-frozen-zoomed');
  const before = await run('redraws');
  await sleep(500);
  check('a frozen view is not redrawn', before > 0 && (await run('redraws')) === before);
  await click('freezeBtn');
  await click('offsetReset');
  check('reset clears the offset', await until(`document.getElementById('offset').textContent === ''`));

  await click('infoBtn');
  const info = await text('infoTable');
  check('Sun data shows today and June', /TodayDec 22SolsticeJun 21.*Sunrise7:39 AM124° SE.*Sunset4:18 PM.*Daylightvs. today8h 39m.*Changeper day\+2s—Sun energyof best day2\d%100%$/.test(info), info);
  check('and leaves out the location', !/46\.0|Location/.test(await text('sunInfo')));
  check('and the date and time', (await text('infoDate')) === 'Tue, Dec 22 · 12:00 PM', await text('infoDate'));
  check('and the sun now', /^Direction180° SElevation20\.\d°Strength\d+%$/.test(await text('infoNow')), await text('infoNow'));
  await shot('8-sun-data');
  await click('closeInfo');
  check('and closes', await run(`document.getElementById('sunInfo').hidden`));

  // Drag the sun along today's line, then bring it back.
  await mouse('mousePressed', 203, 393);
  await mouse('mouseMoved', 280, 330);
  await mouse('mouseMoved', 330, 340);
  await mouse('mouseReleased', 330, 340, 0);
  await sleep(300);
  check('dragging the sun picks a time', /^1[23]:\d\d$/.test(await text('sunTime')), await text('sunTime'));
  check('and leaves Measure alone', await run(`document.getElementById('measure').hidden`));
  await shot('11-sun-dragged');
  await click('sunTimeReset');
  check('and × returns to now', await until(`document.getElementById('sunTime').textContent === ''`));

  // Drag today's line upward: that starts Measure with line A under the pointer.
  await mouse('mousePressed', 100, 397);
  await mouse('mouseMoved', 100, 306);
  await mouse('mouseReleased', 100, 306, 0);
  await sleep(300);
  check('dragging the line starts Measure', !(await run(`document.getElementById('measure').hidden`)));
  check('and picks another date', !/^Dec 2/.test(await text('labelA')), await text('labelA'));
  await click('addB');
  await run(`document.getElementById('sliderB').value = 700; document.getElementById('sliderB').dispatchEvent(new Event('input')); 0`);
  await sleep(300);
  check('two lines give date windows', /^A–B: .*\(\d+d\)/.test(await text('window')), await text('window'));
  await shot('5-measure');
  await click('infoBtn');
  const all = await text('infoTable');
  check('Sun data has A and B too', /^TodayDec 22SolsticeJun 21A\w+ \d+B\w+ \d+First/.test(all), all);
  check('and fits the screen', await run(`(() => { const w = document.querySelector('.tablewrap'); return w.scrollWidth <= w.clientWidth; })()`));
  await shot('9-sun-data-all');
  await click('closeInfo');
  await look(110, 12);
  await shot('6-measure-sunrise');
  await look(235, 9);
  await shot('7-sunset');

  // The phone stops the camera while the page is away; coming back restarts it.
  await run(`document.getElementById('cam').srcObject.getTracks().forEach((t) => t.stop())`);
  check('a stopped camera is noticed', !(await run(`sunshine.camera.active`)));
  check('and hides sun lock', await until(hidden('lock')));
  await shot('10-no-camera');
  await run(`document.dispatchEvent(new Event('visibilitychange'))`);
  check('and restarted on return', await until(`sunshine.camera.active && window.cameraStarts === 2`));
  check('with sun lock back', await until(`!${hidden('lock')}`));

  check('no errors on the page', errors.length === 0, errors.join('\n'));
} finally {
  chrome.kill();
  await server.close();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
console.log(`Screenshots: ${out}`);
process.exit(failed ? 1 : 0);
