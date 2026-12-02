import { expect, test } from '@playwright/test';
import { findOverflow, findSmallTargets, fling, longPress, showTouches, swipe, tap } from 'playwright-touch';

// A page of the kind a phone gets: a long list, a button, and a row that answers a long press.
const PAGE = `<meta name="viewport" content="width=device-width, initial-scale=1">
<body style="margin:0;font:16px system-ui">
<button id="more" style="display:block;width:100%;height:56px" onclick="this.textContent = 'Loaded'">Load more</button>
<div id="row" style="height:64px;line-height:64px;padding:0 16px;background:#eef"
  oncontextmenu="event.preventDefault()">Hold me</div>
${Array.from({ length: 80 }, (_, i) => `<div style="height:64px;line-height:64px;padding:0 16px;border-bottom:1px solid #ddd">Offer ${i + 1}</div>`).join('')}
<script>
  const row = document.getElementById('row'); let timer;
  row.addEventListener('touchstart', () => { timer = setTimeout(() => (row.textContent = 'Held'), 500); });
  row.addEventListener('touchend', () => clearTimeout(timer));
</script>`;

test.beforeEach(async ({ page }) => {
  await page.setContent(PAGE);
  await showTouches(page);
});

test('a swipe moves the list by its stroke and no further', async ({ page }) => {
  await swipe(page, { direction: 'up', distance: 300 });
  await page.waitForTimeout(600);
  // The first 15 px of any stroke tell the browser that this is a scroll and not a tap.
  expect(await page.evaluate(() => Math.round(scrollY))).toBe(285);
});

test('a fling carries on by momentum', async ({ page }) => {
  await fling(page, { direction: 'up', distance: 300 });
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(600);
});

test('a tap is a click and a long press is held', async ({ page }) => {
  await tap(page.locator('#more'));
  await expect(page.locator('#more')).toHaveText('Loaded');
  await longPress(page.locator('#row'));
  await expect(page.locator('#row')).toHaveText('Held');
});

test('the page fits the phone and nothing on it is too small for a finger', async ({ page }) => {
  expect(await findOverflow(page)).toEqual([]);
  expect(await findSmallTargets(page)).toEqual([]);
});
