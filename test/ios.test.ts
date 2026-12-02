// Runs against Safari in an iPhone simulator, when one is booted and idb is installed.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { connectSimulator, type IosSimulator } from '../src/ios/simulator.ts';
import { doubleTap, findSmallTargets, gesture, rotate, showTouches } from '../src/index.ts';
import { READ_TURN, TURN_PAGE, type Turn } from './turn-page.ts';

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
const skip = bootedIphone() ? false : 'no booted iPhone simulator, or idb is missing';

const PAGE = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>ios test</title>
<body style="margin:0;font:16px system-ui"><button id="b" style="display:block;width:200px;height:80px;margin:20px">press</button>
<button id="far" style="position:absolute;left:300px;top:420px;width:80px;height:50px" onclick="window.farClicks = (window.farClicks || 0) + 1">far</button>
<div style="height:9000px;background:linear-gradient(#fff,#99b)"></div>
<script>
  window.seen = { clicks: 0, trusted: 0, held: 0, touches: 0 };
  const b = document.getElementById('b'); let down = 0;
  b.addEventListener('click', (e) => { seen.clicks++; if (e.isTrusted) seen.trusted++; });
  b.addEventListener('touchstart', () => { down = performance.now(); }, { passive: true });
  b.addEventListener('touchend', () => { seen.held = Math.round(performance.now() - down); }, { passive: true });
  b.addEventListener('contextmenu', (e) => e.preventDefault());
  addEventListener('touchstart', (e) => { if (e.isTrusted) seen.touches++; }, { passive: true });
</script>`;

const PLAYGROUND = readFileSync(new URL('../demo/playground.html', import.meta.url), 'utf8');

let server: Server;
const visits: Record<string, number> = {};
let url = '';
let phone: IosSimulator;
const settle = () => new Promise((resolve) => setTimeout(resolve, 2500));

before(async () => {
  if (skip) return;
  server = createServer((request, response) => {
    visits[request.url!] = (visits[request.url!] ?? 0) + 1;
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(request.url === '/play' ? PLAYGROUND : request.url === '/turn' ? TURN_PAGE : PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  // PLAYWRIGHT_TOUCH_IDB=1 runs the same tests through idb, even when WebDriverAgent is up.
  phone = await connectSimulator(process.env.PLAYWRIGHT_TOUCH_IDB ? { wda: 'http://127.0.0.1:9' } : {});
});
after(async () => {
  if (skip) return;
  // When connecting failed there is no phone, and the server must still be closed or the run never ends.
  await phone?.close();
  server?.close();
});

test('Safari opens a page and answers from it', { skip }, async () => {
  await phone.page.goto(url);
  assert.equal(await phone.page.evaluate(() => document.title), 'ios test');
  assert.match(await phone.page.evaluate<string>('navigator.userAgent'), /iPhone/);
  assert.equal(
    await phone.page.evaluate(() => new Promise<number>((resolve) => setTimeout(() => resolve(42), 50))),
    42,
  );
  await assert.rejects(phone.page.evaluate('nothing.here'), /the page threw/);
});

test('a tap is a real touch and becomes a click', { skip }, async () => {
  await phone.page.goto(url);
  await phone.page.tap('#b');
  await new Promise((resolve) => setTimeout(resolve, 600));
  const seen = await phone.page.evaluate<{ clicks: number; trusted: number; touches: number }>('seen');
  assert.deepEqual([seen.clicks, seen.trusted], [1, 1]);
  assert.ok(seen.touches >= 1, 'the touch itself was trusted');
});

test('a long press keeps the finger down', { skip }, async () => {
  await phone.page.goto(url);
  await phone.page.longPress('#b', { duration: 900 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const held = (await phone.page.evaluate<{ held: number }>('seen')).held;
  assert.ok(held >= 800, `held for ${held} ms`);
});

test('a swipe scrolls by about its stroke and a fling much further', { skip }, async () => {
  await phone.page.goto(url);
  const top = () => phone.page.evaluate<number>('Math.round(scrollY)');
  await phone.page.swipe({ direction: 'up', distance: 300 });
  await settle();
  const swiped = await top();
  assert.ok(swiped >= 250 && swiped <= 600, `a 300 px swipe moved the page ${swiped} px`);
  await phone.page.fling({ direction: 'up', distance: 300 });
  await settle();
  const flung = (await top()) - swiped;
  assert.ok(flung > swiped * 1.5, `the fling moved it ${flung} px against ${swiped} px for the swipe`);
});

test('a missing element is named', { skip }, async () => {
  await phone.page.goto(url);
  await assert.rejects(phone.page.tap('#nowhere'), /nothing on the page matches #nowhere/);
});

test('Safari reports paints and a slow tap, and says what it cannot measure', { skip }, async () => {
  const loaded = await phone.page.coldLoad(url, { settle: 500 });
  assert.ok(loaded.fcp !== null && loaded.fcp > 0, `first paint ${loaded.fcp}`);
  assert.ok(loaded.ttfb !== null);
  assert.equal(loaded.cls, null, 'Safari does not report layout shift');
  assert.equal(loaded.longTasks, null);
  await phone.page.evaluate(() => {
    document.getElementById('b')!.addEventListener('click', () => {
      const end = performance.now() + 200;
      while (performance.now() < end);
    });
  });
  await phone.page.tap('#b');
  await new Promise((resolve) => setTimeout(resolve, 800));
  const after = await phone.page.vitals();
  assert.ok(after.inp !== null && after.inp >= 150, `the 200 ms handler was measured as ${after.inp} ms`);
});

test('a film of a fling shows the screen changing', { skip }, async () => {
  await phone.page.goto(url);
  const film = await phone.page.film(() => phone.page.fling({ direction: 'up' }), { settle: 1500 });
  assert.ok(film.frames.length >= 5, `${film.frames.length} frames`);
  for (const frame of film.frames) assert.equal(frame.jpeg.subarray(0, 2).toString('hex'), 'ffd8');
  assert.notDeepEqual(film.frames[0]!.jpeg, film.frames.at(-1)!.jpeg, 'the last frame differs from the first');
  assert.ok(film.scrolledFor !== null && film.scrolledFor > 200, `the page scrolled for ${film.scrolledFor} ms`);
  assert.ok(film.longestPause < 400, `the longest pause while scrolling was ${film.longestPause} ms`);
});

test('two fingers spread and close on an element', { skip }, async (t) => {
  if (phone.touch !== 'WebDriverAgent') return t.skip('two fingers need WebDriverAgent');
  await phone.page.goto(url + 'play');
  await phone.page.pinch('#map', { scale: 2 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const state = await phone.page.evaluate<{ maxFingers: number; gapStart: number; gapEnd: number }>('__state');
  assert.equal(state.maxFingers, 2);
  assert.ok(
    Math.abs(state.gapEnd / state.gapStart - 2) < 0.3,
    `the gap grew ${(state.gapEnd / state.gapStart).toFixed(2)} times`,
  );
});

test('a drag with a rest picks the card up and drops it on the slot', { skip }, async (t) => {
  if (phone.touch !== 'WebDriverAgent') return t.skip('a rest before the drag needs WebDriverAgent');
  await phone.page.goto(url + 'play');
  await phone.page.drag('#card', '#slot', { hold: 450 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const result = await phone.page.evaluate(() => {
    const card = document.getElementById('card')!.getBoundingClientRect();
    const slot = document.getElementById('slot')!.getBoundingClientRect();
    return {
      pickedUp: (window as unknown as { __state: { pickedUp: boolean } }).__state.pickedUp,
      off: Math.round(Math.hypot(card.left - slot.left, card.top - slot.top)),
    };
  });
  assert.equal(result.pickedUp, true);
  assert.ok(result.off <= 12, `the card ended ${result.off} px from the slot`);
});

test('two fingers on the page zoom it', { skip }, async (t) => {
  if (phone.touch !== 'WebDriverAgent') return t.skip('two fingers need WebDriverAgent');
  await phone.page.goto(url);
  await phone.page.pinch(null, { scale: 2 });
  await new Promise((resolve) => setTimeout(resolve, 800));
  const zoom = await phone.page.evaluate(() => visualViewport!.scale);
  assert.ok(zoom > 1.9 && zoom < 2.1, `asked for 2, the page is at ${zoom.toFixed(2)}`);
});

test('going to the address that is already open loads it again', { skip }, async () => {
  await phone.page.goto(url + '?again');
  await phone.page.evaluate(() => void ((window as unknown as { leftover: number }).leftover = 1));
  const before = visits['/?again'] ?? 0;
  await phone.page.goto(url + '?again');
  assert.equal((visits['/?again'] ?? 0) - before, 1, 'the server was asked once more');
  assert.equal(
    await phone.page.evaluate(() => (window as unknown as { leftover?: number }).leftover ?? null),
    null,
    'and it is a fresh document',
  );
});

test('after the page was zoomed, a tap still lands on the element', { skip }, async (t) => {
  if (phone.touch !== 'WebDriverAgent') return t.skip('zooming needs two fingers');
  await phone.page.goto(url);
  await phone.page.pinch(null, { scale: 2 });
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.ok((await phone.page.evaluate(() => visualViewport!.scale)) > 1.5, 'the page is zoomed in');
  // A small button away from the corner: a wrong conversion of positions misses it.
  await phone.page.tap('#far');
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(await phone.page.evaluate(() => (window as unknown as { farClicks?: number }).farClicks ?? 0), 1);
  await phone.page.pinch(null, { scale: 0.4 });
  await new Promise((resolve) => setTimeout(resolve, 800));
});

test('going to another place in the same document returns at once', { skip }, async () => {
  await phone.page.goto(url);
  await phone.page.evaluate(() => void ((window as unknown as { kept: number }).kept = 7));
  const started = Date.now();
  await phone.page.goto(url + '#lower');
  assert.ok(Date.now() - started < 3000, `it took ${Date.now() - started} ms`);
  assert.equal(await phone.page.evaluate<string>('location.hash'), '#lower');
  assert.equal(
    await phone.page.evaluate(() => (window as unknown as { kept?: number }).kept ?? null),
    7,
    'the document is the same one',
  );
});

test('going to another site and back does not wait for answers from the page that is gone', { skip }, async () => {
  await phone.page.goto(url);
  const started = Date.now();
  await phone.page.goto('https://example.com/');
  assert.equal(await phone.page.evaluate(() => document.title), 'Example Domain');
  await phone.page.goto(url);
  assert.equal(await phone.page.evaluate(() => document.title), 'ios test');
  assert.ok(Date.now() - started < 12_000, `two navigations took ${Date.now() - started} ms`);
});

test('in Safari too, a tap on something under a fixed bar is refused', { skip }, async () => {
  await phone.page.goto(url);
  await phone.page.evaluate(
    () =>
      void document.body.insertAdjacentHTML(
        'afterbegin',
        '<div id="bar" style="position:fixed;inset:0 0 auto 0;height:140px;background:#333;z-index:5"></div>',
      ),
  );
  await assert.rejects(phone.page.tap('#b'), /#b is covered by div#bar/);
  assert.equal((await phone.page.evaluate<{ clicks: number }>('seen')).clicks, 0);
});

test('an address that ends in a bare # is the same document as well', { skip }, async () => {
  await phone.page.goto(url);
  const started = Date.now();
  await phone.page.goto(url + '#');
  assert.ok(Date.now() - started < 3000, `it took ${Date.now() - started} ms`);
});

test('a page that is as small as it gets says so when asked to shrink', { skip }, async (t) => {
  if (phone.touch !== 'WebDriverAgent') return t.skip('zooming needs two fingers');
  await phone.page.goto(url);
  await assert.rejects(phone.page.pinch(null, { scale: 0.5 }), /the page did not zoom/);
});

test(
  'asked to shrink far below what the page allows, Safari stops at the smallest and stays on the page',
  { skip },
  async (t) => {
    if (phone.touch !== 'WebDriverAgent') return t.skip('zooming needs two fingers');
    await phone.page.goto(url);
    await phone.page.pinch(null, { scale: 2 });
    await phone.page.pinch(null, { scale: 0.1 });
    await new Promise((resolve) => setTimeout(resolve, 800));
    const after = await phone.page.evaluate(() => ({ zoom: visualViewport!.scale, inFront: document.hasFocus() }));
    assert.ok(Math.abs(after.zoom - 1) < 0.02, `zoom ${after.zoom}`);
    assert.ok(after.inFront, 'the tab overview did not open');
  },
);

test('in Safari a double tap is two clicks and a dblclick', { skip }, async () => {
  await phone.page.goto(url + 'turn');
  await doubleTap(phone.page.locator('#twice'));
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal((await phone.page.evaluate<Turn>(READ_TURN)).events, 'click,click,dblclick');
});

test('in Safari two fingers turn by the angle asked for and keep their distance', { skip }, async (t) => {
  if (phone.touch !== 'WebDriverAgent') return t.skip('two fingers need WebDriverAgent');
  await phone.page.goto(url + 'turn');
  for (const degrees of [90, -45]) {
    await rotate(phone.page.locator('#dial'), { degrees });
    const { turned, gaps, most } = await phone.page.evaluate<Turn>(READ_TURN);
    assert.equal(most, 2);
    assert.ok(Math.abs(turned - degrees) <= 3, `asked for ${degrees}, turned ${turned}`);
    assert.ok(gaps[1] - gaps[0] <= 6, `the gap went from ${gaps[0]} to ${gaps[1]} px`);
  }
});

test('in Safari a free-form gesture passes through its points', { skip }, async (t) => {
  await phone.page.goto(url + 'turn');
  const bent = {
    fingers: [
      [
        { x: 50, y: 120 },
        { x: 250, y: 120 },
        { x: 250, y: 320 },
      ],
    ],
    duration: 400,
  };
  if (phone.touch !== 'WebDriverAgent') {
    await assert.rejects(gesture(phone.page, bent), /not a straight line needs WebDriverAgent/);
    return t.skip('a bent path needs WebDriverAgent');
  }
  await gesture(phone.page, bent);
  const { trail } = await phone.page.evaluate<Turn>(READ_TURN);
  assert.ok(
    trail.some(([x, y]) => Math.abs(x - 250) <= 6 && Math.abs(y - 120) <= 6),
    'the finger came by the corner',
  );
  assert.deepEqual(trail.at(-1), [250, 320]);
});

test(
  'in Safari the dots follow the fingers, stay through a navigation and do not change a swipe',
  { skip },
  async (t) => {
    if (phone.touch !== 'WebDriverAgent') return t.skip('compared against the swipe through WebDriverAgent');
    const swiped = async () => {
      await phone.page.goto(url);
      await phone.page.swipe({ direction: 'up', distance: 300 });
      await settle();
      return phone.page.evaluate(() => Math.round(scrollY));
    };
    const plain = await swiped();
    await showTouches(phone.page);
    const shown = await swiped();
    assert.ok(Math.abs(plain - shown) <= 2, `${plain} px without the dots, ${shown} px with them`);
    // The page went somewhere new in between, and the dots came along.
    await phone.page.goto(url + 'turn');
    await phone.page.evaluate(
      "void addEventListener('touchmove', () => { window.mostDots = Math.max(window.mostDots || 0, document.querySelectorAll('[data-playwright-touch=\"fingers\"] > div').length); }, { passive: true })",
    );
    await phone.page.pinch('#dial', { scale: 2 });
    assert.equal(await phone.page.evaluate<number>('window.mostDots'), 2);
  },
);

test('a film that goes to another page on the way still knows how long that page scrolled', { skip }, async () => {
  await phone.page.goto(url + 'turn');
  const film = await phone.page.film(
    async () => {
      await phone.page.goto(url);
      await phone.page.fling({ direction: 'up' });
    },
    { settle: 1500 },
  );
  assert.ok(film.scrolledFor !== null && film.scrolledFor > 200, `the page scrolled for ${film.scrolledFor} ms`);
});

test('in Safari too, small buttons packed together are named', { skip }, async () => {
  await phone.page.goto(url + 'turn');
  assert.deepEqual(await findSmallTargets(phone.page), []);
  await phone.page.evaluate(
    'void document.body.insertAdjacentHTML(\'afterbegin\', \'<div style="display:flex;gap:4px;padding:40px"><button id="x" aria-label="close" style="width:16px;height:16px;padding:0;border:0"></button><button id="y" aria-label="share" style="width:16px;height:16px;padding:0;border:0"></button></div>\')',
  );
  assert.deepEqual(await findSmallTargets(phone.page), [
    { element: 'button#x', text: 'close', width: 16, height: 16 },
    { element: 'button#y', text: 'share', width: 16, height: 16 },
  ]);
});
