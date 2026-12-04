// WebKit and Firefox have no touch input for Playwright. There the gestures are events made by
// script: the page's handlers run, the browser itself does nothing with the finger. These tests
// say what that covers and what it does not.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { firefox, webkit, type Browser, type BrowserType, type Page } from 'playwright-core';
import { doubleTap, fling, longPress, pinch, swipe, tap } from '../src/index.ts';

process.env.PLAYWRIGHT_TOUCH_QUIET = '1';
const lib = (path: string) => fileURLToPath(new URL(`../node_modules/${path}`, import.meta.url));
const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';

for (const [name, engine] of [
  ['WebKit', webkit],
  ['Firefox', firefox],
] as [string, BrowserType][]) {
  // A machine without this browser (the first CI step, before any download) skips its tests.
  describe(name, { skip: !existsSync(engine.executablePath()) && `${name} is not installed` }, () => {
    let browser: Browser;
    before(async () => {
      browser = await engine.launch();
    });
    after(() => browser?.close());
    const open = async (html: string, scripts: string[] = [], styles: string[] = []): Promise<Page> => {
      const context = await browser.newContext({ viewport: { width: 393, height: 851 }, hasTouch: true });
      const page = await context.newPage();
      await page.setContent(`${VIEWPORT}<body style="margin:0">${html}`);
      for (const style of styles) await page.addStyleTag({ path: lib(style) });
      for (const script of scripts) await page.addScriptTag({ path: lib(script) });
      return page;
    };

    test('a tap is a click, a double tap two clicks and a dblclick', async () => {
      const page = await open(
        `<button id="b" style="width:200px;height:80px">b</button><input type="checkbox" id="c" style="width:60px;height:60px">
         <script>window.heard = []; for (const t of ['touchstart','touchend','pointerdown','pointerup','click','dblclick']) b.addEventListener(t, (e) => heard.push(t));</script>`,
      );
      await tap(page.locator('#b'));
      assert.deepEqual(await page.evaluate<string[]>('heard.splice(0)'), [
        'pointerdown',
        'touchstart',
        'pointerup',
        'touchend',
        'click',
      ]);
      await doubleTap(page.locator('#b'));
      assert.deepEqual(
        (await page.evaluate<string[]>('heard.splice(0)')).filter((t) => t === 'click' || t === 'dblclick'),
        ['click', 'click', 'dblclick'],
      );
      await tap(page.locator('#c'));
      assert.equal(await page.locator('#c').isChecked(), true, 'the click does what a click does');
    });

    test('a long press keeps the finger down for its duration', async () => {
      const page = await open(
        `<div id="row" style="height:120px;background:#ddd"></div>
         <script>let t0; row.addEventListener('touchstart', () => t0 = performance.now()); row.addEventListener('touchend', () => window.held = performance.now() - t0);</script>`,
      );
      await longPress(page.locator('#row'), { duration: 500 });
      const held = await page.evaluate<number>('held');
      assert.ok(held >= 480 && held < 700, `${held} ms`);
    });

    test('Swiper and Embla follow a swipe', async () => {
      const slides = (cls: string, style: string) =>
        [1, 2, 3, 4].map((n) => `<div class="${cls}" style="${style}">slide ${n}</div>`).join('');
      const swiper = await open(
        `<div class="swiper" id="carousel" style="height:240px"><div class="swiper-wrapper">${slides('swiper-slide', 'height:240px')}</div></div>`,
        ['swiper/swiper-bundle.min.js'],
        ['swiper/swiper-bundle.min.css'],
      );
      await swiper.evaluate("window.carousel = new Swiper('#carousel')");
      await swipe(swiper.locator('#carousel'), { direction: 'left' });
      await swiper.waitForTimeout(600);
      assert.equal(await swiper.evaluate<number>('carousel.activeIndex'), 1);

      const embla = await open(
        `<div id="carousel" style="overflow:hidden"><div style="display:flex">${slides('', 'flex:0 0 100%;min-width:0;height:240px')}</div></div>`,
        ['embla-carousel/embla-carousel.umd.js'],
      );
      await embla.evaluate("window.carousel = EmblaCarousel(document.getElementById('carousel'))");
      await fling(embla.locator('#carousel'), { direction: 'left' });
      await embla.waitForTimeout(800);
      assert.equal(await embla.evaluate<number>('carousel.selectedScrollSnap()'), 1);
    });

    test('Hammer.js recognises a swipe and a pinch with its scale', async () => {
      const page = await open('<div id="pad" style="height:500px;background:#eee"></div>', ['hammerjs/hammer.min.js']);
      await page.evaluate(`
        window.heard = [];
        const hammer = new Hammer.Manager(document.getElementById('pad'));
        hammer.add(new Hammer.Swipe()); hammer.add(new Hammer.Pinch());
        hammer.on('swipeleft pinchend', (e) => heard.push({ type: e.type, scale: e.scale }));
      `);
      await fling(page.locator('#pad'), { direction: 'left' });
      await pinch(page.locator('#pad'), { scale: 2 });
      await page.waitForTimeout(300);
      const heard = await page.evaluate<{ type: string; scale: number }[]>('heard');
      assert.ok(
        heard.some((e) => e.type === 'swipeleft'),
        JSON.stringify(heard),
      );
      const pinched = heard.find((e) => e.type === 'pinchend');
      assert.ok(pinched && Math.abs(pinched.scale - 2) < 0.2, JSON.stringify(heard));
    });

    test('the page itself does not scroll, and a pinch on the page says why it cannot zoom', async () => {
      const page = await open('<div style="height:6000px"></div>');
      await swipe(page, { direction: 'up', distance: 300 });
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => scrollY), 0);
      await assert.rejects(pinch(page, { scale: 2 }), /only Chromium offers/);
    });
  });
}
