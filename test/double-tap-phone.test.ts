// On a real phone Chrome can take a double tap for a zoom. Emulated Chrome never does, so the zoom
// is played here by a page that reports one, and the browser is said to be a phone's.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser, type Page } from 'playwright-core';
import { doubleTap } from '../src/index.ts';
import { realPhones } from '../src/chromium/gestures.ts';

const PAGE = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
  <body style="margin:0"><button id="twice" style="display:block;width:200px;height:60px;margin:20px">twice</button>
  <script>
    window.seen = [];
    for (const type of ['touchstart', 'click', 'dblclick']) addEventListener(type, () => seen.push(type), true);
  </script>`;

let browser: Browser;
before(async () => {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome' });
});
after(() => browser.close());
const phonePage = async (): Promise<Page> => {
  const context = await browser.newContext({ viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true });
  realPhones.add(context);
  const page = await context.newPage();
  await page.setContent(PAGE);
  return page;
};
const seen = (page: Page) => page.evaluate(() => (window as unknown as { seen: string[] }).seen.join(','));

test('on a phone a double tap that does not zoom is made once', async () => {
  const page = await phonePage();
  await doubleTap(page.locator('#twice'));
  await page.waitForTimeout(400);
  assert.equal(await seen(page), 'touchstart,click,touchstart,click,dblclick');
});

test('on a phone a double tap that zoomed the page is made again', async () => {
  const page = await phonePage();
  // The page says it is a fifth larger from the second touch on, as Chrome does after its zoom, and
  // says so only that once.
  await page.evaluate(() => {
    let touches = 0;
    let scale = 1;
    addEventListener('touchstart', () => void (++touches === 2 && (scale = 1.2)), true);
    Object.defineProperty(window, 'visualViewport', { get: () => ({ scale: touches > 2 ? 1 : scale }) });
  });
  await doubleTap(page.locator('#twice'));
  await page.waitForTimeout(400);
  const touches = (await seen(page)).split(',').filter((type) => type === 'touchstart').length;
  assert.equal(touches, 4);
});
