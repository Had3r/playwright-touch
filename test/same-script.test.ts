// One script, written once, run in Chrome on an emulated phone and in Safari in an iPhone simulator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import {
  coldLoad,
  connectSimulator,
  findOverflow,
  fling,
  swipe,
  tap,
  watchVitals,
  type SharedPage,
} from '../src/index.ts';

const PAGE = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>same script</title>
<body style="margin:0;font:16px system-ui"><button id="b" style="display:block;width:200px;height:80px;margin:20px">press</button>
<div style="height:9000px;background:linear-gradient(#fff,#99b)"></div>
<script>window.clicks = 0; document.getElementById('b').addEventListener('click', () => { clicks++; const end = performance.now() + 120; while (performance.now() < end); });</script>`;

async function journey(page: SharedPage, url: string) {
  const loaded = await coldLoad(page, url, { settle: 400 });
  const vitals = await watchVitals(page);
  await tap(page.locator('#b'));
  await new Promise((resolve) => setTimeout(resolve, 700));
  const clicks = await page.evaluate(() => (window as unknown as { clicks: number }).clicks);
  await swipe(page, { direction: 'up', distance: 300 });
  await new Promise((resolve) => setTimeout(resolve, 2000));
  const swiped = await page.evaluate(() => Math.round(scrollY));
  await fling(page, { direction: 'up', distance: 300 });
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const flung = (await page.evaluate(() => Math.round(scrollY))) - swiped;
  const fitted = await findOverflow(page);
  await page.evaluate(
    () =>
      void document.body.insertAdjacentHTML('afterbegin', '<div id="banner" style="width:150vw;height:20px"></div>'),
  );
  return { loaded, after: await vitals.read(), clicks, swiped, flung, fitted, wide: await findOverflow(page) };
}

function check(result: Awaited<ReturnType<typeof journey>>) {
  assert.ok(result.loaded.fcp !== null && result.loaded.fcp > 0, 'the cold load painted');
  assert.equal(result.clicks, 1, 'the tap became one click');
  assert.ok(
    result.after.inp !== null && result.after.inp >= 100,
    `the slow click was measured as ${result.after.inp} ms`,
  );
  assert.ok(result.swiped >= 250 && result.swiped <= 600, `the swipe moved the page ${result.swiped} px`);
  assert.ok(result.flung > result.swiped * 1.5, `the fling moved it ${result.flung} px`);
  assert.deepEqual(result.fitted, [], 'the page fits');
  assert.deepEqual(
    result.wide.map((one) => one.element),
    ['div#banner'],
    'and a banner half as wide again is found',
  );
}

async function serve() {
  const server = createServer((_request, response) =>
    response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`, close: () => server.close() };
}

test('the script runs in Chrome on an emulated phone', async () => {
  const site = await serve();
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome' });
  const context = await browser.newContext({
    viewport: { width: 393, height: 851 },
    deviceScaleFactor: 2.75,
    isMobile: true,
    hasTouch: true,
  });
  try {
    check(await journey(await context.newPage(), site.url));
  } finally {
    await browser.close();
    site.close();
  }
});

function bootedIphone(): boolean {
  try {
    execFileSync('idb', ['--help'], { stdio: 'ignore' });
    return /iPhone.*\(Booted\)/.test(
      execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted'], { encoding: 'utf8' }),
    );
  } catch {
    return false;
  }
}

test(
  'the same script runs in Safari in an iPhone simulator',
  { skip: bootedIphone() ? false : 'no booted iPhone simulator, or idb is missing' },
  async () => {
    const site = await serve();
    const phone = await connectSimulator();
    try {
      check(await journey(phone.page, site.url));
    } finally {
      await phone.close();
      site.close();
    }
  },
);
