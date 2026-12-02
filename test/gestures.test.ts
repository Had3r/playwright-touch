import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { fling, swipe } from '../src/index.ts';

const url = 'data:text/html,' + encodeURIComponent(readFileSync(new URL('../demo/page.html', import.meta.url), 'utf8'));
const stroke = { from: { x: 196, y: 680 }, to: { x: 196, y: 170 } };
const distance = stroke.from.y - stroke.to.y;
const scrolled = (page: Page) => page.evaluate(() => Math.round(scrollY));

let browser: Browser;
let context: BrowserContext;
before(async () => {
  browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome',
    headless: true,
  });
  context = await browser.newContext({
    viewport: { width: 393, height: 851 },
    deviceScaleFactor: 2.75,
    isMobile: true,
    hasTouch: true,
  });
});
after(() => browser.close());

async function listPage(): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForTimeout(200);
  return page;
}

test('swipe moves the page by about the length of the stroke and stops', async () => {
  const page = await listPage();
  await swipe(page, stroke);
  const lifted = await scrolled(page);
  await page.waitForTimeout(800);
  const settled = await scrolled(page);
  assert.ok(lifted > distance * 0.85 && lifted <= distance, `scrolled ${lifted} px for a ${distance} px stroke`);
  assert.equal(settled, lifted, 'the page does not carry on after the finger lifts');
  await page.close();
});

test('fling carries on by momentum after the finger lifts', async () => {
  const page = await listPage();
  await fling(page, stroke);
  const lifted = await scrolled(page);
  await page.waitForTimeout(2500);
  const settled = await scrolled(page);
  assert.ok(settled - lifted > distance, `momentum added ${settled - lifted} px after a ${distance} px stroke`);
  await page.close();
});

test('the page receives trusted touch events, one start and one end per gesture', async () => {
  const page = await listPage();
  await swipe(page, stroke);
  const log = await page.evaluate(() => (window as any).__log.touch);
  assert.equal(log.start, 1);
  assert.equal(log.end, 1);
  assert.ok(log.move >= 5);
  assert.equal(log.trusted, log.start + log.move + log.end, 'every event is trusted');
  await page.close();
});

test('gestures can follow one another on the same page', async () => {
  const page = await listPage();
  await swipe(page, stroke);
  await page.waitForTimeout(400);
  const first = await scrolled(page);
  await swipe(page, { from: stroke.to, to: stroke.from });
  await page.waitForTimeout(400);
  assert.ok(first > 0);
  assert.ok((await scrolled(page)) < first * 0.2, 'the reverse stroke brings the page back');
  await page.close();
});

// ---------------------------------------------------------------- gestures on elements
import { drag, longPress, pinch, steadyScrollArgs, tap } from '../src/index.ts';

const playground =
  'data:text/html,' + encodeURIComponent(readFileSync(new URL('../demo/playground.html', import.meta.url), 'utf8'));
async function playgroundPage(): Promise<Page> {
  const page = await context.newPage();
  await page.goto(playground);
  await page.waitForTimeout(200);
  return page;
}
const state = (page: Page) => page.evaluate(() => (window as any).__state);

test('swipe across an element in a direction scrolls that element, not the page', async () => {
  const page = await playgroundPage();
  await swipe(page.locator('#carousel'), { direction: 'left' });
  await page.waitForTimeout(500);
  const result = await page.evaluate(() => ({
    carousel: Math.round(document.getElementById('carousel')!.scrollLeft),
    page: Math.round(scrollY),
  }));
  assert.ok(result.carousel > 150, `carousel moved ${result.carousel} px`);
  assert.equal(result.page, 0);
  await page.close();
});

test('fling across a carousel carries further than a swipe of the same length', async () => {
  const page = await playgroundPage();
  const left = () => page.evaluate(() => Math.round(document.getElementById('carousel')!.scrollLeft));
  await swipe(page.locator('#carousel'), { direction: 'left', distance: 200 });
  await page.waitForTimeout(600);
  const swiped = await left();
  await page.evaluate(() => (document.getElementById('carousel')!.scrollLeft = 0));
  await fling(page.locator('#carousel'), { direction: 'left', distance: 200 });
  await page.waitForTimeout(2000);
  assert.ok((await left()) > swiped * 1.5, `fling ${await left()} px, swipe ${swiped} px`);
  await page.close();
});

test('longPress keeps the finger down without moving it', async () => {
  const page = await playgroundPage();
  await longPress(page.locator('#press'), { duration: 800 });
  const s = await state(page);
  assert.ok(s.held >= 750, `held for ${s.held} ms`);
  await page.close();
});

test('drag with a hold picks a card up and drops it on the destination', async () => {
  const page = await playgroundPage();
  await drag(page.locator('#card'), page.locator('#slot'), { hold: 400 });
  const result = await page.evaluate(() => {
    const c = document.getElementById('card')!.getBoundingClientRect(),
      s = document.getElementById('slot')!.getBoundingClientRect();
    return {
      dx: Math.round(Math.abs(c.left + c.width / 2 - (s.left + s.width / 2))),
      dy: Math.round(Math.abs(c.top + c.height / 2 - (s.top + s.height / 2))),
      pickedUp: (window as any).__state.pickedUp,
    };
  });
  assert.equal(result.pickedUp, true);
  assert.ok(result.dx <= 4 && result.dy <= 4, `card is ${result.dx},${result.dy} px from the slot`);
  await page.close();
});

test('drag without a hold does not pick up a card that needs a long press', async () => {
  const page = await playgroundPage();
  await drag(page.locator('#card'), page.locator('#slot'));
  assert.equal((await state(page)).pickedUp, false);
  await page.close();
});

test('pinch gives an element two fingers that spread or close by the given scale', async () => {
  const page = await playgroundPage();
  await pinch(page.locator('#map'), { scale: 2 });
  const out = await state(page);
  assert.equal(out.maxFingers, 2);
  assert.ok(Math.abs(out.gapEnd / out.gapStart - 2) < 0.15, `gap grew ${(out.gapEnd / out.gapStart).toFixed(2)} times`);
  await pinch(page.locator('#map'), { scale: 0.5 });
  const closed = await state(page);
  assert.ok(
    Math.abs(closed.gapEnd / closed.gapStart - 0.5) < 0.1,
    `gap shrank to ${(closed.gapEnd / closed.gapStart).toFixed(2)}`,
  );
  await page.close();
});

// Desktop Chrome on Linux does not pinch-zoom pages, also with --enable-pinch (tried on GitHub's runner).
const zooms = process.platform !== 'linux';

test(
  'where the browser does not zoom pages, pinch on the page says so',
  { skip: zooms ? 'this browser zooms' : false },
  async () => {
    const page = await listPage();
    await assert.rejects(pinch(page, { scale: 2 }), /the page did not zoom/);
    await page.close();
  },
);

test(
  'pinch on the page zooms it by the scale asked for, in and back out',
  { skip: zooms ? false : 'desktop Chrome on Linux does not zoom pages' },
  async () => {
    const page = await listPage();
    const zoom = () => page.evaluate(() => visualViewport!.scale);
    await pinch(page, { scale: 1.5 });
    await page.waitForTimeout(300);
    const zoomedIn = await zoom();
    assert.ok(Math.abs(zoomedIn - 1.5) < 0.1, `asked for 1.5, got ${zoomedIn.toFixed(2)}`);
    await pinch(page, { scale: 1 / 1.5 });
    await page.waitForTimeout(300);
    assert.ok(Math.abs((await zoom()) - 1) < 0.1, `back at ${(await zoom()).toFixed(2)}`);
    await page.close();
  },
);

test(
  'pinch works on a page that is already zoomed in twice or more',
  { skip: zooms ? false : 'desktop Chrome on Linux does not zoom pages' },
  async () => {
    const page = await listPage();
    const zoom = () => page.evaluate(() => visualViewport!.scale);
    await pinch(page, { scale: 2 });
    await page.waitForTimeout(300);
    await pinch(page, { scale: 1.5 });
    await page.waitForTimeout(300);
    assert.ok(Math.abs((await zoom()) - 3) < 0.2, `asked for 3 in two steps, got ${(await zoom()).toFixed(2)}`);
    await pinch(page, { scale: 1 / 3 });
    await page.waitForTimeout(300);
    assert.ok(Math.abs((await zoom()) - 1) < 0.1, `back at ${(await zoom()).toFixed(2)}`);
    await page.close();
  },
);

test('a swipe across an element taller than the screen stays on the part that is visible', async () => {
  const page = await context.newPage();
  await page.setContent(
    '<meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0"><main id="tall" style="height:6000px;background:linear-gradient(#fff,#88a)" onclick="window.at = [event.clientX, event.clientY]"></main>',
  );
  await tap(page.locator('#tall'));
  await page.waitForTimeout(300);
  const at = await page.evaluate(() => (window as unknown as { at?: number[] }).at ?? null);
  assert.ok(at && at[1]! > 0 && at[1]! < 851, `the tap landed at ${JSON.stringify(at)}, on the screen`);
  await swipe(page.locator('#tall'), { direction: 'up' });
  await page.waitForTimeout(500);
  assert.ok((await scrolled(page)) > 300, `the page scrolled ${await scrolled(page)} px`);
  await page.close();
});

test('a page and a selector where a locator belongs is refused with the right call', async () => {
  const page = await listPage();
  const wrong = tap as unknown as (page: Page, selector: string) => Promise<void>;
  await assert.rejects(() => wrong(page, '#more'), /Write tap\(page\.locator\('#more'\)\)/);
  await page.close();
});

test('a drag whose ends cannot be on screen together says so', async () => {
  const page = await context.newPage();
  await page.setContent(
    '<meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0"><div id="a" style="height:60px;background:#7a4"></div><div style="height:4000px"></div><div id="b" style="height:60px;background:#47a"></div>',
  );
  await assert.rejects(
    drag(page.locator('#a'), page.locator('#b')),
    /both ends of a drag have to be on screen together/,
  );
  await page.close();
});

test('with scroll smoothing off, every swipe moves the page by exactly the same amount', async () => {
  const channel = process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome';
  const args = await steadyScrollArgs({ channel });
  // Chromium honours only the last such switch, so Playwright's own names must still be in it.
  assert.match(args[0]!, /^--disable-features=.*PaintHolding.*ResamplingScrollEvents$/);
  const steady = await chromium.launch({ channel, headless: true, args });
  const seen = new Set<number>();
  try {
    for (let run = 0; run < 12; run++) {
      const fresh = await steady.newContext({
        viewport: { width: 393, height: 851 },
        deviceScaleFactor: 2.75,
        isMobile: true,
        hasTouch: true,
      });
      const page = await fresh.newPage();
      await page.goto(url);
      await swipe(page, { direction: 'up', distance: 300 });
      await page.waitForTimeout(400);
      seen.add(await scrolled(page));
      await fresh.close();
    }
  } finally {
    await steady.close();
  }
  assert.equal(seen.size, 1, `twelve swipes ended at ${[...seen].join(', ')} px`);
  assert.equal([...seen][0], 285, 'the stroke less the 15 px the browser waits before it calls a touch a scroll');
});

test('a test that fakes the page clock does not throw the gestures off', async () => {
  const page = await listPage();
  // A fixed time years away: read as the device's clock, it would stamp every touch in the far future.
  await page.clock.install({ time: new Date('2040-01-01T00:00:00Z') });
  await swipe(page, stroke);
  await page.clock.runFor(1000);
  const moved = await scrolled(page);
  assert.ok(Math.abs(moved - (distance - 15)) < 40, `the swipe moved the page ${moved} px`);
  await page.close();
});

// ---------------------------------------------------------------- page state and the phone
import { phoneState } from '../src/android.ts';

test('gestures still work after the page content is set again', async () => {
  const page = await context.newPage();
  const html = readFileSync(new URL('../demo/page.html', import.meta.url), 'utf8');
  await page.setContent(html);
  await page.waitForTimeout(200);
  await swipe(page, stroke);
  await page.waitForTimeout(400);
  await page.setContent(html);
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(200);
  await swipe(page, stroke);
  await page.waitForTimeout(400);
  assert.ok((await scrolled(page)) > distance * 0.85);
  await page.close();
});

test('a gesture on a page that is not on screen fails with a message instead of hanging', async () => {
  const page = await listPage();
  await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' }));
  await assert.rejects(() => swipe(page, stroke), /not on screen/);
  await page.close();
});

test('phoneState reads a locked, a sleeping and a ready phone', () => {
  const awake = 'mWakefulness=Awake\n';
  assert.equal(
    phoneState(
      awake,
      '  mCurrentFocus=Window{a055118 u0 NotificationShade}\n    mShowingDream=false mDreamingLockscreen=true',
    ),
    'locked',
  );
  assert.equal(
    phoneState(
      awake,
      '  mCurrentFocus=Window{7488464 u0 com.android.chrome/org.chromium.chrome.browser.ChromeTabbedActivity}\n    mShowingDream=false mDreamingLockscreen=false',
    ),
    'ready',
  );
  assert.equal(phoneState('mWakefulness=Asleep\n', '  mCurrentFocus=null'), 'screen off');
  assert.equal(phoneState('mWakefulness=Dozing\n', ''), 'screen off');
});
