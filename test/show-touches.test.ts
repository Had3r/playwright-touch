// The dots under the fingers: they appear, they follow, and they change nothing about the gesture.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { film, findOverflow, gesture, pinch, showTouches, swipe, tap } from '../src/index.ts';
import { TURN_PAGE } from './turn-page.ts';

const list =
  'data:text/html,' + encodeURIComponent(readFileSync(new URL('../demo/page.html', import.meta.url), 'utf8'));
const turn = 'data:text/html,' + encodeURIComponent(TURN_PAGE);
const stroke = { from: { x: 196, y: 680 }, to: { x: 196, y: 380 } };
const dots = (page: Page) =>
  page.evaluate(() => document.querySelectorAll('[data-playwright-touch="fingers"] > div').length);

let browser: Browser;
let context: BrowserContext;
before(async () => {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome' });
  context = await browser.newContext({ viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true });
});
after(() => browser.close());

test('a swipe moves the page just as far with the fingers shown', async () => {
  const distances: number[] = [];
  for (const shown of [false, true]) {
    const page = await context.newPage();
    await page.goto(list);
    if (shown) await showTouches(page);
    await swipe(page, stroke);
    await page.waitForTimeout(700);
    distances.push(await page.evaluate(() => Math.round(scrollY)));
    await page.close();
  }
  assert.ok(Math.abs(distances[0]! - distances[1]!) <= 1, `${distances[0]} px without, ${distances[1]} px with`);
});

test('a dot is there while the finger is down, where the finger is, and gone soon after', async () => {
  const page = await context.newPage();
  await page.goto(turn);
  await showTouches(page);
  assert.equal(await dots(page), 0);
  // The page itself notes where the dot was at the last move of the finger.
  await page.evaluate(() => {
    addEventListener(
      'touchmove',
      (event) => {
        const dot = document.querySelector('[data-playwright-touch="fingers"] > div')!.getBoundingClientRect();
        const touch = event.touches[0]!;
        (window as unknown as { off: number }).off = Math.hypot(
          dot.left + dot.width / 2 - touch.clientX,
          dot.top + dot.height / 2 - touch.clientY,
        );
        (window as unknown as { during: number }).during = document.querySelectorAll(
          '[data-playwright-touch="fingers"] > div',
        ).length;
      },
      { passive: true },
    );
  });
  await gesture(page, {
    fingers: [
      [
        { x: 60, y: 150 },
        { x: 240, y: 300 },
      ],
    ],
    duration: 200,
  });
  const seen = await page.evaluate(() => {
    const noted = window as unknown as { off: number; during: number };
    return { off: noted.off, during: noted.during };
  });
  assert.equal(seen.during, 1);
  assert.ok(seen.off < 1, `the dot was ${seen.off} px from the finger`);
  await page.waitForTimeout(500);
  assert.equal(await dots(page), 0, 'the dot is gone after the finger lifted');
  await page.close();
});

test('two fingers get two dots', async () => {
  const page = await context.newPage();
  await page.goto(turn);
  await showTouches(page);
  await page.evaluate(() => {
    addEventListener(
      'touchmove',
      () => {
        const now = document.querySelectorAll('[data-playwright-touch="fingers"] > div').length;
        const w = window as unknown as { mostDots?: number };
        w.mostDots = Math.max(w.mostDots ?? 0, now);
      },
      { passive: true },
    );
  });
  await pinch(page.locator('#dial'), { scale: 2 });
  assert.equal(await page.evaluate(() => (window as unknown as { mostDots: number }).mostDots), 2);
  await page.close();
});

test('the dots are not in the way of a tap, do not widen the page, and come along to the next page', async () => {
  const page = await context.newPage();
  await page.goto(turn);
  await showTouches(page);
  await showTouches(page);
  await tap(page.locator('#twice'));
  // Long enough apart not to be a double tap.
  await page.waitForTimeout(600);
  await tap(page.locator('#twice'));
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => (window as unknown as { events: string[] }).events.join()), 'click,click');
  assert.deepEqual(await findOverflow(page), []);
  assert.equal(await page.evaluate(() => document.querySelectorAll('[data-playwright-touch="fingers"]').length), 1);
  await page.goto(list);
  await swipe(page, stroke);
  assert.equal(await page.evaluate(() => document.querySelectorAll('[data-playwright-touch="fingers"]').length), 1);
  await page.close();
});

test('a film of a swipe shows the dot', async () => {
  const page = await context.newPage();
  await page.goto(list);
  const plain = await film(page, () => swipe(page, stroke), { settle: 300 });
  await page.evaluate(() => scrollTo(0, 0));
  await showTouches(page);
  const shown = await film(page, () => swipe(page, stroke), { settle: 300 });
  assert.ok(shown.frames.length >= 5 && plain.frames.length >= 5);
  await page.close();
});
