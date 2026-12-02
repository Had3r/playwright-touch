// A real iPhone on the cable. These tests put fingers on a person's own phone, so they only run
// when asked for: IPHONE=1 node --test test/iphone.test.ts. Safari on the phone may be closed and
// opened again. The phone has to be unlocked, with Web Inspector switched on
// and WebDriverAgent running on it.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { connectIphone, doubleTap, drag, pinch, rotate, swipe, tap, type IosPhone } from '../src/index.ts';

const asked = process.env.IPHONE === '1';
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let phone: IosPhone;

interface Seen {
  clicks: number;
  doubles: number;
  scale: number;
  turn: number;
  dragged: [number, number] | null;
}
declare global {
  interface Window {
    __seen: Seen;
  }
}

before(async () => {
  if (!asked) return;
  phone = await connectIphone({ restartSafari: true });
  await phone.page.goto('https://example.com/');
  await phone.page.evaluate(() => {
    document.body.innerHTML =
      '<button id="button" style="display:block;width:200px;height:60px;margin:20px">button</button>' +
      '<div id="map" style="width:300px;height:300px;margin:20px;background:#ccd;touch-action:none"></div>' +
      '<div id="from" style="position:absolute;left:40px;top:460px;width:60px;height:60px;background:#88c;touch-action:none"></div>' +
      '<div id="to" style="position:absolute;left:260px;top:600px;width:60px;height:60px;background:#c88"></div>' +
      '<div style="height:4000px"></div>';
    window.__seen = { clicks: 0, doubles: 0, scale: 1, turn: 0, dragged: null };
    const button = document.getElementById('button')!;
    button.addEventListener('click', () => window.__seen.clicks++);
    button.addEventListener('dblclick', () => window.__seen.doubles++);
    const map = document.getElementById('map')!;
    let apart = 0;
    let angle = 0;
    const read = (event: TouchEvent) => {
      const [first, second] = [event.touches[0]!, event.touches[1]!];
      return {
        apart: Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY),
        angle: (Math.atan2(second.clientY - first.clientY, second.clientX - first.clientX) * 180) / Math.PI,
      };
    };
    map.addEventListener('touchstart', (event) => {
      if (event.touches.length === 2) ({ apart, angle } = read(event));
    });
    map.addEventListener('touchmove', (event) => {
      if (event.touches.length !== 2) return;
      const now = read(event);
      window.__seen.scale = now.apart / apart;
      window.__seen.turn = (((now.angle - angle) % 360) + 360) % 360;
    });
    document.getElementById('from')!.addEventListener('touchmove', (event) => {
      window.__seen.dragged = [Math.round(event.touches[0]!.clientX), Math.round(event.touches[0]!.clientY)];
    });
  });
});
after(async () => {
  await phone?.close();
});
const seen = () => phone.page.evaluate(() => window.__seen);
/** Waits for something the phone does a moment after the finger lifts. Returns how long it took. */
const until = async (met: () => Promise<boolean>, timeout = 3000): Promise<number> => {
  const started = Date.now();
  while (Date.now() - started < timeout && !(await met())) await wait(50);
  return Date.now() - started;
};

test('the page on the phone is as wide as the screen', { skip: !asked }, async () => {
  const sizes = await phone.page.evaluate(() => ({ page: innerWidth, screen: screen.width }));
  assert.equal(sizes.page, sizes.screen);
});

test('a tap is one click and a double tap is a dblclick', { skip: !asked }, async () => {
  await tap(phone.page.locator('#button'));
  const clicked = await until(async () => (await seen()).clicks === 1);
  assert.equal((await seen()).clicks, 1, `no click within ${clicked} ms`);
  await doubleTap(phone.page.locator('#button'));
  await until(async () => (await seen()).doubles === 1);
  assert.equal((await seen()).doubles, 1);
});

test('a pinch and a rotate arrive as two fingers at the asked scale and angle', { skip: !asked }, async () => {
  await pinch(phone.page.locator('#map'), { scale: 1.8 });
  await wait(300);
  assert.ok(Math.abs((await seen()).scale - 1.8) < 0.05, `scale was ${(await seen()).scale}`);
  await rotate(phone.page.locator('#map'), { degrees: 90 });
  await wait(300);
  assert.ok(Math.abs((await seen()).turn - 90) < 2, `turn was ${(await seen()).turn}`);
});

test('a drag ends on the middle of its destination', { skip: !asked }, async () => {
  await drag(phone.page.locator('#from'), phone.page.locator('#to'));
  await wait(300);
  // The destination is scrolled into view first, so its middle is read where it is now.
  const middle = await phone.page.evaluate(() => {
    const box = document.getElementById('to')!.getBoundingClientRect();
    return [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)];
  });
  const dragged = (await seen()).dragged!;
  // The page may sit a fraction of a pixel off after scrolling, which rounds either way.
  assert.ok(
    Math.abs(dragged[0] - middle[0]!) <= 1 && Math.abs(dragged[1] - middle[1]!) <= 1,
    `the finger ended at ${dragged}, the middle is ${middle}`,
  );
});

test('a swipe moves the page by about its length and then stops', { skip: !asked }, async () => {
  await phone.page.evaluate(() => {
    for (const id of ['map', 'from', 'to']) document.getElementById(id)!.remove();
    scrollTo(0, 0);
  });
  await wait(300);
  await swipe(phone.page, { direction: 'up', distance: 300 });
  await wait(700);
  const moved = await phone.page.evaluate(() => Math.round(scrollY));
  assert.ok(moved >= 265 && moved <= 300, `the page moved ${moved} px`);
});
