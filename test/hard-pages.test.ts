// Pages that are harder than a plain list: frames, shadow DOM, scrollers inside scrollers,
// things that cover other things.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { drag, fling, longPress, swipe, tap } from '../src/index.ts';

let browser: Browser;
let context: BrowserContext;
before(async () => {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome' });
  context = await browser.newContext({
    viewport: { width: 393, height: 851 },
    deviceScaleFactor: 2.75,
    isMobile: true,
    hasTouch: true,
  });
});
after(() => browser.close());

const open = async (body: string): Promise<Page> => {
  const page = await context.newPage();
  await page.setContent(
    `<meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0;font:16px system-ui">${body}`,
  );
  return page;
};
const rows = (count: number) =>
  Array.from({ length: count }, (_, i) => `<div style="height:60px;border-bottom:1px solid #ccc">row ${i}</div>`).join(
    '',
  );

test('a tap reaches a button inside a frame', async () => {
  const page = await open(
    `<div style="height:120px"></div><iframe id="f" style="width:300px;height:200px;border:0;margin-left:40px"></iframe><script>addEventListener('message', (e) => (window.got = e.data))</script>`,
  );
  await page
    .frameLocator('#f')
    .locator('body')
    .evaluate((body) => {
      body.style.margin = '0';
      body.innerHTML = '<button id="in" style="width:160px;height:60px;margin:30px">in</button>';
      body.querySelector('#in')!.addEventListener('click', () => parent.postMessage('clicked', '*'));
    });
  await tap(page.frameLocator('#f').locator('#in'));
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => (window as unknown as { got?: string }).got ?? null), 'clicked');
  await page.close();
});

test('a swipe scrolls a list inside a frame, not the page', async () => {
  const frame = `<body style="margin:0">${rows(80).replace(/'/g, '')}`;
  const page = await open(
    `<div style="height:100px"></div><iframe id="f" style="width:393px;height:500px;border:0" srcdoc='${frame}'></iframe><div style="height:3000px"></div>`,
  );
  await swipe(page.frameLocator('#f').locator('body'), { direction: 'up', distance: 200 });
  await page.waitForTimeout(500);
  const inner = await page
    .frameLocator('#f')
    .locator('body')
    .evaluate(() => Math.round(document.scrollingElement!.scrollTop));
  assert.ok(inner > 150, `the frame scrolled ${inner} px`);
  assert.equal(await page.evaluate(() => Math.round(scrollY)), 0, 'the page stayed');
  await page.close();
});

test('a tap reaches a button inside shadow DOM', async () => {
  const page = await open(
    `<div id="host" style="margin:200px 0 0 60px"></div><script>const root = document.getElementById('host').attachShadow({ mode: 'open' }); root.innerHTML = '<button id="deep" style="width:180px;height:60px">deep</button>'; root.getElementById('deep').addEventListener('click', () => (window.deepClicks = (window.deepClicks || 0) + 1));</script>`,
  );
  await tap(page.locator('#deep'));
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => (window as unknown as { deepClicks?: number }).deepClicks ?? 0), 1);
  await page.close();
});

test('a fling inside a scroller scrolls it and leaves the page where it was', async () => {
  const page = await open(
    `<div style="height:150px"></div><div id="box" style="height:400px;overflow-y:auto;overscroll-behavior:contain">${rows(200)}</div><div style="height:3000px"></div>`,
  );
  await fling(page.locator('#box'), { direction: 'up' });
  await page.waitForTimeout(2200);
  const inner = await page.locator('#box').evaluate((element) => Math.round(element.scrollTop));
  assert.ok(inner > 400, `the box scrolled ${inner} px`);
  assert.equal(await page.evaluate(() => Math.round(scrollY)), 0, 'the page stayed');
  await page.close();
});

test('a tap on something covered by a fixed bar says what is in the way', async () => {
  const page = await open(
    `<div style="position:fixed;inset:0 0 auto 0;height:120px;background:#333;z-index:5" id="bar"></div><button id="under" style="position:absolute;top:30px;left:40px;width:200px;height:60px" onclick="window.underClicks = 1">under</button><div style="height:3000px"></div>`,
  );
  await assert.rejects(tap(page.locator('#under')), /covered by|in the way/);
  assert.equal(
    await page.evaluate(() => (window as unknown as { underClicks?: number }).underClicks ?? 0),
    0,
    'and nothing was clicked by mistake',
  );
  await page.close();
});

test('a tap on a child of the target still counts as the target', async () => {
  const page = await open(
    `<button id="outer" style="margin:200px 0 0 40px;width:240px;height:80px" onclick="window.outerClicks = (window.outerClicks || 0) + 1"><span style="display:block;width:100%;height:100%;line-height:80px">label</span></button>`,
  );
  await tap(page.locator('#outer'));
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => (window as unknown as { outerClicks?: number }).outerClicks ?? 0), 1);
  await page.close();
});

test('a long press on an element that a CSS transform has moved lands on it', async () => {
  const page = await open(
    `<div id="moved" style="width:120px;height:120px;background:#7a4;transform:translate(180px,400px) scale(1.5)"></div><script>let down = 0; const m = document.getElementById('moved'); m.addEventListener('touchstart', () => (down = performance.now())); m.addEventListener('touchend', () => (window.held = Math.round(performance.now() - down))); m.addEventListener('contextmenu', (e) => e.preventDefault());</script>`,
  );
  await longPress(page.locator('#moved'), { duration: 500 });
  await page.waitForTimeout(100);
  const held = await page.evaluate(() => (window as unknown as { held?: number }).held ?? 0);
  assert.ok(held >= 450, `held for ${held} ms`);
  await page.close();
});

test('a swipe goes the right way in a right-to-left carousel', async () => {
  const slides = Array.from(
    { length: 12 },
    (_, i) => `<div style="flex:0 0 240px;height:140px;background:#dde">slide ${i}</div>`,
  ).join('');
  const page = await open(
    `<div id="rtl" dir="rtl" style="display:flex;overflow-x:auto;gap:8px;margin-top:200px">${slides}</div>`,
  );
  await swipe(page.locator('#rtl'), { direction: 'right', distance: 200 });
  await page.waitForTimeout(500);
  const left = await page.locator('#rtl').evaluate((element) => Math.round(element.scrollLeft));
  assert.ok(left < -150, `in a right-to-left scroller the finger going right moves it to ${left}`);
  await page.close();
});

test('a drag works when the page is scrolled and both ends are far down', async () => {
  const page =
    await open(`<div style="height:2000px"></div><div id="board" style="position:relative;height:320px;background:#f4f4f4;touch-action:none"><div id="card" style="position:absolute;left:20px;top:20px;width:80px;height:80px;background:#7a4;touch-action:none"></div><div id="slot" style="position:absolute;right:20px;bottom:20px;width:80px;height:80px;border:2px dashed #888"></div></div><div style="height:2000px"></div>
<script>const card = document.getElementById('card'); let grab = null;
card.addEventListener('touchstart', (e) => { const t = e.touches[0], r = card.getBoundingClientRect(); grab = { dx: t.clientX - r.left, dy: t.clientY - r.top }; });
card.addEventListener('touchmove', (e) => { const t = e.touches[0], b = document.getElementById('board').getBoundingClientRect(); card.style.left = t.clientX - b.left - grab.dx + 'px'; card.style.top = t.clientY - b.top - grab.dy + 'px'; });</script>`);
  await drag(page.locator('#card'), page.locator('#slot'));
  await page.waitForTimeout(200);
  const off = await page.evaluate(() => {
    const c = document.getElementById('card')!.getBoundingClientRect(),
      s = document.getElementById('slot')!.getBoundingClientRect();
    return Math.round(Math.hypot(c.left - s.left, c.top - s.top));
  });
  assert.ok(off <= 6, `the card ended ${off} px from the slot`);
  await page.close();
});

test('a button in a frame under a bar of the page around it is refused', async () => {
  const page = await open(
    `<div id="bar" style="position:fixed;inset:0 0 auto 0;height:140px;background:#333;z-index:5"></div><iframe id="f" style="width:300px;height:200px;border:0;margin:60px 0 0 40px"></iframe><div style="height:3000px"></div>`,
  );
  await page
    .frameLocator('#f')
    .locator('body')
    .evaluate((body) => {
      body.style.margin = '0';
      body.innerHTML = '<button id="in" style="width:160px;height:60px;margin:6px">in</button>';
    });
  await assert.rejects(tap(page.frameLocator('#f').locator('#in')), /in a frame that div#bar covers/);
  await page.close();
});

test('an element that is hidden where it would be touched is not touched through its parent', async () => {
  const page = await open(
    `<div id="parent" style="margin:200px 0 0 40px;width:240px;height:80px;background:#dde" onclick="window.parentClicks = 1"><button id="ghost" style="visibility:hidden;width:240px;height:80px">ghost</button></div>`,
  );
  await assert.rejects(tap(page.locator('#ghost')), /covered by div#parent/);
  assert.equal(await page.evaluate(() => (window as unknown as { parentClicks?: number }).parentClicks ?? 0), 0);
  await page.close();
});

test('a link that lets touches through to the card it sits in can still be tapped', async () => {
  const page = await open(
    `<div id="card" style="margin:200px 0 0 40px;width:240px;height:80px;background:#dde" onclick="window.cardClicks = (window.cardClicks || 0) + 1"><span id="label" style="display:block;height:80px;pointer-events:none">label</span></div>`,
  );
  await tap(page.locator('#label'));
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => (window as unknown as { cardClicks?: number }).cardClicks ?? 0), 1);
  await page.close();
});

test('a tap on a list taller than its frame lands inside the frame', async () => {
  const page = await open(
    `<div style="height:100px"></div><iframe id="f" style="width:393px;height:300px;border:0"></iframe><button id="below" style="display:block;width:393px;height:400px" onclick="window.belowClicks = 1">below</button>`,
  );
  await page
    .frameLocator('#f')
    .locator('body')
    .evaluate((body) => {
      body.style.margin = '0';
      body.innerHTML = '<div id="tall" style="height:1000px;background:linear-gradient(#fff,#99b)"></div>';
      body
        .querySelector('#tall')!
        .addEventListener('click', (event) => parent.postMessage({ y: (event as MouseEvent).clientY }, '*'));
    });
  await page.evaluate(() =>
    addEventListener('message', (event) => ((window as unknown as { got: unknown }).got = event.data)),
  );
  await tap(page.frameLocator('#f').locator('#tall'));
  await page.waitForTimeout(300);
  const got = await page.evaluate(() => (window as unknown as { got?: { y: number } }).got ?? null);
  assert.ok(got && got.y > 0 && got.y < 300, `the click arrived in the frame at ${JSON.stringify(got)}`);
  assert.equal(
    await page.evaluate(() => (window as unknown as { belowClicks?: number }).belowClicks ?? 0),
    0,
    'and not on the button under the frame',
  );
  await page.close();
});

test('another frame lying over the frame of the target is not mistaken for it', async () => {
  const page = await open(
    `<iframe id="f" style="width:300px;height:200px;border:0;margin:100px 0 0 40px"></iframe><iframe id="chat" style="position:fixed;left:40px;top:100px;width:300px;height:200px;border:0;z-index:9;background:#fff"></iframe>`,
  );
  await page
    .frameLocator('#f')
    .locator('body')
    .evaluate((body) => {
      body.style.margin = '0';
      body.innerHTML = '<button id="in" style="width:160px;height:60px;margin:30px">in</button>';
    });
  await assert.rejects(tap(page.frameLocator('#f').locator('#in')), /in a frame that iframe#chat covers/);
  await page.close();
});

test('a bar inside the frame in between covers a button two frames deep', async () => {
  const build = async (bar: string) => {
    const page = await open(
      `<iframe id="outer" style="width:340px;height:400px;border:0;margin:80px 0 0 20px"></iframe><div style="height:2000px"></div>`,
    );
    await page
      .frameLocator('#outer')
      .locator('body')
      .evaluate((body, extra) => {
        body.style.margin = '0';
        body.innerHTML = `${extra}<iframe id="deep" style="width:300px;height:200px;border:2px solid #999;margin:40px 0 0 10px"></iframe>`;
      }, bar);
    const deep = page.frameLocator('#outer').frameLocator('#deep');
    await deep.locator('body').evaluate((body) => {
      body.style.margin = '0';
      body.innerHTML =
        '<button id="in" style="width:160px;height:60px;margin:6px" onclick="window.clicked = true">in</button>';
    });
    return { page, button: deep.locator('#in') };
  };
  const covered = await build(
    '<div id="notice" style="position:fixed;inset:0 0 auto 0;height:120px;background:#333;z-index:5"></div>',
  );
  await assert.rejects(tap(covered.button), /in a frame that div#notice covers/);
  await covered.page.close();
  // Without the bar the same button, two frames deep and behind a border, takes the tap.
  const free = await build('');
  await tap(free.button);
  await free.page.waitForTimeout(200);
  assert.equal(await free.button.evaluate(() => (window as unknown as { clicked?: boolean }).clicked), true);
  await free.page.close();
});

test('a tap lands on a button inside a frame that is scaled down and padded', async () => {
  const page = await open(
    `<iframe id="f" style="width:600px;height:400px;border:4px solid #999;padding:10px;transform:scale(0.5);transform-origin:0 0;margin:60px 0 0 20px"></iframe><div style="height:2000px"></div>`,
  );
  const button = page.frameLocator('#f').locator('#in');
  await page
    .frameLocator('#f')
    .locator('body')
    .evaluate((body) => {
      body.style.margin = '0';
      body.innerHTML =
        '<button id="in" style="width:160px;height:60px;margin:240px 0 0 380px" onclick="window.clicked = true">in</button>';
    });
  await tap(button);
  await page.waitForTimeout(200);
  assert.equal(await button.evaluate(() => (window as unknown as { clicked?: boolean }).clicked), true);
  await page.close();
});
