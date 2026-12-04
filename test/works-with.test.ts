// The gestures against the libraries people ask about first: two carousels, a map and a gesture
// recogniser. Each test loads the library's own build from node_modules into an emulated phone
// and checks what the library made of the touch, not what the page scrolled.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { doubleTap, fling, longPress, pinch, rotate, swipe } from '../src/index.ts';

const lib = (path: string) => fileURLToPath(new URL(`../node_modules/${path}`, import.meta.url));
const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';

let browser: Browser;
before(async () => {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome' });
});
after(() => browser.close());

async function open(html: string, files: { scripts?: string[]; styles?: string[] }): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.setContent(`${VIEWPORT}<body style="margin:0">${html}`);
  for (const style of files.styles ?? []) await page.addStyleTag({ path: lib(style) });
  for (const script of files.scripts ?? []) await page.addScriptTag({ path: lib(script) });
  return page;
}
test('Swiper: a swipe moves one slide, and a swipe back returns', async () => {
  // The carousel is as tall as its slides, so a stroke through its middle lands on a slide. Swiper
  // ignores a touch on the empty part of its container, under a real finger too.
  const page = await open(
    `<div class="swiper" id="carousel" style="height:240px"><div class="swiper-wrapper">${[1, 2, 3, 4, 5]
      .map((n) => `<div class="swiper-slide" style="height:240px">slide ${n}</div>`)
      .join('')}</div></div>`,
    { scripts: ['swiper/swiper-bundle.min.js'], styles: ['swiper/swiper-bundle.min.css'] },
  );
  await page.evaluate("window.carousel = new Swiper('#carousel')");
  const active = () => page.evaluate<number>('carousel.activeIndex');

  await swipe(page.locator('#carousel'), { direction: 'left' });
  await page.waitForTimeout(600);
  assert.equal(await active(), 1);

  await fling(page.locator('#carousel'), { direction: 'left' });
  await page.waitForTimeout(600);
  assert.equal(await active(), 2);

  await swipe(page.locator('#carousel'), { direction: 'right' });
  await page.waitForTimeout(600);
  assert.equal(await active(), 1);
});

test('Embla: a swipe selects the next slide', async () => {
  const page = await open(
    `<div id="carousel" style="overflow:hidden"><div style="display:flex">${[1, 2, 3, 4, 5]
      .map((n) => `<div style="flex:0 0 100%;min-width:0;height:240px">slide ${n}</div>`)
      .join('')}</div></div>`,
    { scripts: ['embla-carousel/embla-carousel.umd.js'] },
  );
  await page.evaluate("window.carousel = EmblaCarousel(document.getElementById('carousel'))");
  const selected = () => page.evaluate<number>('carousel.selectedScrollSnap()');

  await swipe(page.locator('#carousel'), { direction: 'left' });
  await page.waitForTimeout(800);
  assert.equal(await selected(), 1);

  await fling(page.locator('#carousel'), { direction: 'right' });
  await page.waitForTimeout(800);
  assert.equal(await selected(), 0);
});

test('Leaflet: a swipe pans the map and a pinch zooms it', async () => {
  const page = await open('<div id="map" style="height:500px"></div>', {
    scripts: ['leaflet/dist/leaflet.js'],
    styles: ['leaflet/dist/leaflet.css'],
  });
  await page.evaluate("window.map = L.map('map', { zoomAnimation: false }).setView([50.26, 19.02], 10)");
  const state = () =>
    page.evaluate<{ zoom: number; lng: number }>('({ zoom: map.getZoom(), lng: map.getCenter().lng })');
  const start = await state();

  await swipe(page.locator('#map'), { direction: 'left', distance: 200 });
  await page.waitForTimeout(600);
  const panned = await state();
  assert.ok(panned.lng > start.lng, `the centre moved east: ${start.lng} to ${panned.lng}`);
  assert.equal(panned.zoom, 10);

  await pinch(page.locator('#map'), { scale: 2 });
  await page.waitForTimeout(800);
  assert.equal((await state()).zoom, 11, 'twice the distance between the fingers is one zoom level');
});

test('Hammer.js: swipe, pinch, rotate, press and double tap are each recognised', async () => {
  const page = await open('<div id="pad" style="height:500px;background:#eee"></div>', {
    scripts: ['hammerjs/hammer.min.js'],
  });
  await page.evaluate(`
    window.heard = [];
    const hammer = new Hammer.Manager(document.getElementById('pad'));
    hammer.add(new Hammer.Swipe());
    hammer.add(new Hammer.Pinch());
    hammer.add(new Hammer.Rotate()).recognizeWith(hammer.get('pinch'));
    hammer.add(new Hammer.Press());
    hammer.add(new Hammer.Tap({ event: 'doubletap', taps: 2 }));
    hammer.on('swipeleft pinchend rotateend press doubletap', (e) =>
      heard.push({ type: e.type, scale: e.scale, rotation: e.rotation }));
  `);
  const heard = () => page.evaluate<{ type: string; scale: number; rotation: number }[]>('heard');
  const pad = page.locator('#pad');

  await fling(pad, { direction: 'left' });
  await page.waitForTimeout(300);
  assert.deepEqual(
    (await heard()).map((e) => e.type),
    ['swipeleft'],
  );

  await pinch(pad, { scale: 2 });
  await page.waitForTimeout(300);
  const pinched = (await heard()).find((e) => e.type === 'pinchend');
  assert.ok(pinched && Math.abs(pinched.scale - 2) < 0.15, `scale ${pinched?.scale}`);

  await rotate(pad, { degrees: 60 });
  await page.waitForTimeout(300);
  const turned = (await heard()).filter((e) => e.type === 'rotateend').at(-1);
  assert.ok(turned && Math.abs(Math.abs(turned.rotation) - 60) < 8, `rotation ${turned?.rotation}`);

  await longPress(pad);
  await page.waitForTimeout(300);
  assert.ok((await heard()).some((e) => e.type === 'press'));

  await doubleTap(pad);
  await page.waitForTimeout(500);
  assert.ok((await heard()).some((e) => e.type === 'doubletap'));
});
