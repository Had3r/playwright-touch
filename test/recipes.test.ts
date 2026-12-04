// The gestures named after what a person does, in emulated Chrome.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser, type Page } from 'playwright-core';
import { edgeSwipe, pullToRefresh, swipeUntilVisible, twoFingerSwipe } from '../src/index.ts';

const PAGE = `<meta name="viewport" content="width=device-width, initial-scale=1">
<body style="margin:0">
<div id="strip" style="display:flex;overflow-x:auto;width:100vw;height:120px">
  ${Array.from({ length: 12 }, (_, i) => `<div id="card-${i}" style="flex:0 0 70vw;height:120px;border:1px solid">${i}</div>`).join('')}
</div>
<div id="map" style="height:300px;background:#cde;touch-action:none"></div>
${Array.from({ length: 60 }, (_, i) => `<p id="row-${i}" style="height:120px;margin:0">row ${i}</p>`).join('')}
<script>
  window.seen = { pulled: 0, edge: '', twoFingers: 0, twoMoved: 0 };
  let startY = null, startX = null;
  addEventListener('touchstart', (e) => {
    startY = scrollY === 0 ? e.touches[0].clientY : null;
    startX = e.touches[0].clientX;
    if (e.touches[0].clientX < 12) seen.edge = 'left';
    if (e.touches[0].clientX > innerWidth - 12) seen.edge = 'right';
  }, { passive: true });
  addEventListener('touchmove', (e) => {
    if (startY !== null) seen.pulled = Math.max(seen.pulled, e.touches[0].clientY - startY);
  }, { passive: true });
  const map = document.getElementById('map'); let two = null;
  map.addEventListener('touchstart', (e) => { if (e.touches.length === 2) { seen.twoFingers++; two = e.touches[0].clientY; } });
  map.addEventListener('touchmove', (e) => { if (e.touches.length === 2 && two !== null) seen.twoMoved = e.touches[0].clientY - two; });
</script>`;

let browser: Browser;
let page: Page;
before(async () => {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome' });
});
after(() => browser.close());
const fresh = async () => {
  const context = await browser.newContext({ viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true });
  page = await context.newPage();
  await page.setContent(PAGE);
};
const seen = () => page.evaluate(() => (window as unknown as { seen: Record<string, number | string> }).seen);
const centreInView = (selector: string) =>
  page.locator(selector).evaluate((element) => {
    const r = element.getBoundingClientRect();
    const y = r.y + r.height / 2;
    const x = r.x + r.width / 2;
    return y >= 0 && y <= innerHeight && x >= 0 && x <= innerWidth;
  });

test('swipeUntilVisible scrolls the page to a row far down and says how many swipes it took', async () => {
  await fresh();
  assert.equal(await centreInView('#row-20'), false);
  const swipes = await swipeUntilVisible(page.locator('#row-20'));
  assert.ok(swipes >= 2 && swipes <= 10, `${swipes} swipes`);
  assert.equal(await centreInView('#row-20'), true);
});

test('swipeUntilVisible returns 0 when the target is in view already', async () => {
  await fresh();
  assert.equal(await swipeUntilVisible(page.locator('#card-0')), 0);
});

test('swipeUntilVisible moves a scrolling element when told which one', async () => {
  await fresh();
  const swipes = await swipeUntilVisible(page.locator('#card-6'), {
    direction: 'left',
    within: page.locator('#strip'),
  });
  assert.ok(swipes >= 1, `${swipes} swipes`);
  assert.equal(await centreInView('#card-6'), true);
  assert.equal(await page.evaluate(() => scrollY), 0, 'the page itself stayed where it was');
});

test('swipeUntilVisible says so when the content stops moving', async () => {
  await fresh();
  // The page is at its top, so a stroke downwards moves nothing.
  await assert.rejects(swipeUntilVisible(page.locator('#row-20'), { direction: 'down' }), /stopped moving/);
});

test('swipeUntilVisible gives up after max swipes', async () => {
  await fresh();
  await assert.rejects(swipeUntilVisible(page.locator('#row-59'), { max: 2, distance: 100 }), /after 2 swipes up/);
});

test('swipeUntilVisible waits out a target that is not on the page yet', async () => {
  await fresh();
  await assert.rejects(swipeUntilVisible(page.locator('#nowhere'), { max: 1 }), /after 1 swipe up/);
});

test('pullToRefresh drags the top of the page down by about half the screen', async () => {
  await fresh();
  await pullToRefresh(page);
  const pulled = (await seen()).pulled as number;
  assert.ok(pulled > 300 && pulled < 500, `${pulled} px`);
});

test('edgeSwipe starts on the edge it is given', async () => {
  await fresh();
  await edgeSwipe(page, { edge: 'left' });
  assert.equal((await seen()).edge, 'left');
  await edgeSwipe(page, { edge: 'right' });
  assert.equal((await seen()).edge, 'right');
});

test('edgeSwipe starts as far from the edge as inset says', async () => {
  await fresh();
  await page.evaluate(() =>
    addEventListener('touchstart', (e) => ((window as unknown as { startX: number }).startX = e.touches[0]!.clientX)),
  );
  await edgeSwipe(page, { edge: 'left', inset: 20 });
  assert.equal(await page.evaluate(() => (window as unknown as { startX: number }).startX), 20);
  await edgeSwipe(page, { edge: 'right', inset: 20 });
  assert.equal(await page.evaluate(() => (window as unknown as { startX: number }).startX), 393 - 20);
});

test('twoFingerSwipe puts two fingers on the element and moves them together', async () => {
  await fresh();
  await twoFingerSwipe(page.locator('#map'), { direction: 'down', distance: 120 });
  const result = await seen();
  assert.equal(result.twoFingers, 1);
  assert.ok(Math.abs((result.twoMoved as number) - 120) <= 3, `${result.twoMoved} px`);
});
