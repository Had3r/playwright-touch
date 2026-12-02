import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext } from 'playwright-core';
import {
  coldLoad,
  film,
  fling,
  longestPauseOf,
  rate,
  tap,
  watchVitals,
  writeComparison,
  writeReport,
} from '../src/index.ts';

// A page with one of everything worth measuring: a stylesheet that may be cached, a block that
// pushes the content down after the load, a button that is slow to answer and a long list.
const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/style.css"></head><body>
<div id="late"></div>
<h1 style="font-size:40px">A heading large enough to be the largest paint</h1>
<button id="slow" style="width:200px;height:60px">slow</button>
<div style="height:6000px;background:linear-gradient(#fff,#88a)"></div>
<script>
  addEventListener('load', () => setTimeout(() => { document.getElementById('late').style.height = '200px'; }, 900));
  document.getElementById('slow').addEventListener('click', () => { const end = performance.now() + 150; while (performance.now() < end); document.body.dataset.clicked = '1'; });
</script></body></html>`;

let server: Server;
let origin = '';
let browser: Browser;
let context: BrowserContext;
const hits: Record<string, number> = {};

before(async () => {
  server = createServer((request, response) => {
    hits[request.url!] = (hits[request.url!] ?? 0) + 1;
    if (request.url === '/style.css')
      response
        .writeHead(200, { 'content-type': 'text/css', 'cache-control': 'max-age=3600' })
        .end('body{margin:0;font-family:sans-serif}');
    else response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome' });
  context = await browser.newContext({
    viewport: { width: 393, height: 851 },
    deviceScaleFactor: 2.75,
    isMobile: true,
    hasTouch: true,
  });
});

after(async () => {
  await browser.close();
  server.close();
});

test('a cold load reports the paints and fetches cached files again', async () => {
  const page = await context.newPage();
  await page.goto(origin + '/');
  await page.goto(origin + '/');
  assert.equal(hits['/style.css'], 1, 'the second ordinary visit takes the stylesheet from the cache');
  const vitals = await coldLoad(page, origin + '/');
  assert.equal(hits['/style.css'], 2, 'the cold load asks the server for it again');
  for (const key of ['ttfb', 'fcp', 'lcp'] as const)
    assert.ok(vitals[key] !== null && vitals[key]! >= 0, `${key} was ${vitals[key]}`);
  assert.ok(vitals.lcp! >= vitals.fcp!, 'the largest paint cannot come before the first one');
  await page.goto(origin + '/');
  assert.equal(hits['/style.css'], 2, 'afterwards the cache is in use again');
  await page.close();
});

test('a block that arrives late shows up as layout shift', async () => {
  const page = await context.newPage();
  // Chrome ignores shifts in the first half second of a new tab, so the block arrives after that.
  const vitals = await coldLoad(page, origin + '/', { settle: 1800 });
  assert.ok(vitals.cls !== null && vitals.cls > 0.05, `layout shift was ${vitals.cls}`);
  await page.close();
});

test('a slow button shows up as the slowest interaction', async () => {
  const page = await context.newPage();
  const vitals = await watchVitals(page);
  await page.goto(origin + '/');
  assert.equal((await vitals.read()).inp, null, 'nothing has been touched yet');
  await tap(page.locator('#slow'));
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => document.body.dataset.clicked), '1', 'the tap became a click');
  const after = await vitals.read();
  assert.ok(after.inp !== null && after.inp >= 120, `the 150 ms handler was measured as ${after.inp} ms`);
  assert.ok(after.longTasks !== null && after.longTasks >= 1, 'and counted as a long task');
  await page.close();
});

test('reading before watching says what went wrong', async () => {
  const page = await context.newPage();
  await page.goto(origin + '/');
  const vitals = await watchVitals(page);
  await assert.rejects(vitals.read(), /before the navigation/);
  await page.close();
});

test('a film of a fling has frames in order, taken while the page moved', async () => {
  const page = await context.newPage();
  await page.goto(origin + '/');
  const recording = await film(page, () => fling(page, { direction: 'up' }), { settle: 1200 });
  assert.ok(recording.frames.length >= 5, `${recording.frames.length} frames`);
  assert.deepEqual(
    recording.frames.map((frame) => frame.at),
    recording.frames.map((frame) => frame.at).sort((a, b) => a - b),
  );
  for (const frame of recording.frames)
    assert.equal(frame.jpeg.subarray(0, 2).toString('hex'), 'ffd8', 'each frame is a JPEG');
  assert.ok((await page.evaluate(() => scrollY)) > 300, 'the page did scroll');
  assert.ok(
    recording.longestPause > 0 && recording.longestPause < 1000,
    `the longest pause was ${recording.longestPause} ms`,
  );
  // How long momentum lasts depends on the machine, so the only upper limit is the film itself.
  assert.ok(
    recording.scrolledFor !== null &&
      recording.scrolledFor > 200 &&
      recording.scrolledFor <= recording.frames.at(-1)!.at + 50,
    `the page scrolled for ${recording.scrolledFor} ms in a film of ${recording.frames.at(-1)!.at} ms`,
  );
  await page.close();
});

test('metrics are rated against the published thresholds', () => {
  assert.equal(rate('lcp', 2500), 'good');
  assert.equal(rate('lcp', 2501), 'needs improvement');
  assert.equal(rate('lcp', 4001), 'poor');
  assert.equal(rate('cls', 0.3), 'poor');
  assert.equal(rate('inp', null), null);
});

test('the report is one file that needs nothing else', async () => {
  const page = await context.newPage();
  const vitals = await coldLoad(page, origin + '/', { settle: 300 });
  const recording = await film(page, () => fling(page, { direction: 'up' }), { settle: 600 });
  const dir = mkdtempSync(join(tmpdir(), 'playwright-touch-test-'));
  const path = join(dir, 'report.html');
  writeReport(path, {
    title: 'Test <report>',
    url: origin + '/',
    device: 'an emulated phone',
    vitals,
    films: [{ label: 'A fling', film: recording }],
    framesPerFilm: 4,
  });
  const html = readFileSync(path, 'utf8');
  rmSync(dir, { recursive: true });
  assert.ok(html.includes('Test &lt;report&gt;'), 'text is escaped');
  assert.equal(html.match(/<img /g)?.length, Math.min(4, recording.frames.length));
  assert.equal(html.match(/(src|href)="(?!data:)/g), null, 'nothing is loaded from elsewhere');
  await page.close();
});

test('a comparison puts devices side by side and says what one of them could not measure', () => {
  const chrome = { ttfb: 200, fcp: 500, lcp: 650, cls: 0.03, inp: 64, interactions: 1, longTasks: 0, blocked: 0 };
  const safari = {
    ttfb: 280,
    fcp: 580,
    lcp: 4100,
    cls: null,
    inp: 16,
    interactions: 1,
    longTasks: null,
    blocked: null,
  };
  const dir = mkdtempSync(join(tmpdir(), 'playwright-touch-test-'));
  const path = join(dir, 'compare.html');
  writeComparison(path, {
    title: 'Side by side',
    url: 'https://example.com/',
    runs: [
      { device: 'Chrome <emulated>', vitals: chrome },
      { device: 'Safari', vitals: safari },
    ],
  });
  const html = readFileSync(path, 'utf8');
  rmSync(dir, { recursive: true });
  assert.ok(
    html.includes('<th scope="col">Chrome &lt;emulated&gt;</th><th scope="col">Safari</th>'),
    'one column per device, in order',
  );
  assert.equal(html.match(/not measured/g)?.length, 2, 'layout shift and long tasks in Safari');
  assert.ok(html.includes('4,100 ms<span class="rating poor">poor</span>'));
  assert.ok(html.includes('650 ms<span class="rating good">good</span>'));
});

test('a value the page planted instead of a number never reaches the report as HTML', async () => {
  const page = await context.newPage();
  const vitals = await watchVitals(page);
  await page.goto(origin + '/');
  await page.evaluate(() => {
    const planted = (window as unknown as { __playwrightTouchVitals: Record<string, unknown> }).__playwrightTouchVitals;
    planted.longTasks = '<img src=x onerror=alert(1)>';
    planted.cls = '<b>big</b>';
  });
  const read = await vitals.read();
  assert.equal(read.longTasks, null);
  assert.equal(read.cls, null);
  const dir = mkdtempSync(join(tmpdir(), 'playwright-touch-test-'));
  writeReport(join(dir, 'r.html'), { title: 't', url: origin, device: 'd', vitals: read });
  assert.ok(!readFileSync(join(dir, 'r.html'), 'utf8').includes('onerror'));
  rmSync(dir, { recursive: true });
  await page.close();
});

test('a report asked for one frame per film shows one', async () => {
  const page = await context.newPage();
  await page.goto(origin + '/');
  const recording = await film(page, () => fling(page, { direction: 'up' }), { settle: 400 });
  const dir = mkdtempSync(join(tmpdir(), 'playwright-touch-test-'));
  writeReport(join(dir, 'r.html'), {
    title: 't',
    url: origin,
    device: 'd',
    vitals: await (await watchVitals(page)).read().catch(() => ({
      ttfb: null,
      fcp: null,
      lcp: null,
      cls: null,
      inp: null,
      interactions: 0,
      longTasks: null,
      blocked: null,
    })),
    films: [{ label: 'one', film: recording }],
    framesPerFilm: 1,
  });
  assert.equal(readFileSync(join(dir, 'r.html'), 'utf8').match(/<img /g)?.length, 1);
  rmSync(dir, { recursive: true });
  await page.close();
});

test('a touch answered too fast to be listed still counts as an interaction', async () => {
  const page = await context.newPage();
  const vitals = await watchVitals(page);
  await page.goto(origin + '/');
  await page.evaluate(
    () =>
      void document.body.insertAdjacentHTML(
        'afterbegin',
        '<button id="quick" style="display:block;width:200px;height:60px">quick</button>',
      ),
  );
  await tap(page.locator('#quick'));
  await page.waitForTimeout(400);
  const read = await vitals.read();
  assert.ok(read.interactions >= 1, `interactions: ${read.interactions}`);
  await page.close();
});

test('pauses are counted while the page moves, not after it has come to rest', () => {
  const jpeg = Buffer.alloc(0);
  // Still, then motion every 16 ms, then a scroll bar fading out a third of a second after the stop.
  const frames = [0, 400, 416, 432, 448, 780, 796].map((at) => ({ at, jpeg }));
  assert.equal(longestPauseOf(frames), 332, 'without knowing when the page stopped, the fade counts');
  assert.equal(longestPauseOf(frames, 448 + 34), 34, 'with it, the fade counts only up to the moment the page stopped');
  // A freeze that begins while the page still moves is counted up to the stop, not dropped.
  const frozen = [0, 400, 416, 432, 1200].map((at) => ({ at, jpeg }));
  assert.equal(longestPauseOf(frozen, 1000), 568);
});

test('a film of something that does not scroll says that nothing scrolled', async () => {
  const page = await context.newPage();
  await page.goto(origin + '/');
  const recording = await film(page, () => tap(page.locator('#slow')), { settle: 400 });
  assert.equal(recording.scrolledFor, null);
  await page.close();
});

test('bringing an element into view before the gesture does not count as the page scrolling', async () => {
  const page = await context.newPage();
  await page.goto(origin + '/');
  await page.evaluate(
    () =>
      void document.body.insertAdjacentHTML(
        'beforeend',
        '<div id="strip" style="display:flex;overflow-x:auto;width:100%"><div style="flex:0 0 300px;height:120px;background:#cde"></div><div style="flex:0 0 300px;height:120px;background:#dce"></div><div style="flex:0 0 300px;height:120px;background:#edc"></div><div style="flex:0 0 300px;height:120px;background:#cde"></div></div>',
      ),
  );
  // The strip is far below the fold, so reaching it scrolls the page first; the gesture then scrolls the strip.
  const recording = await film(page, () => fling(page.locator('#strip'), { direction: 'left' }), { settle: 1200 });
  assert.ok(
    recording.scrolledFor !== null && recording.scrolledFor > 150,
    `the strip scrolled for ${recording.scrolledFor} ms`,
  );
  assert.ok((await page.locator('#strip').evaluate((element) => element.scrollLeft)) > 100);
  await page.close();
});

test('a film of a wheel scroll knows that the page scrolled', async () => {
  const page = await context.newPage();
  await page.goto(origin + '/');
  const recording = await film(
    page,
    async () => {
      await page.mouse.move(200, 400);
      await page.mouse.wheel(0, 600);
    },
    { settle: 500 },
  );
  assert.ok(recording.scrolledFor !== null, 'a wheel turn opens the watch as a touch does');
  await page.close();
});
