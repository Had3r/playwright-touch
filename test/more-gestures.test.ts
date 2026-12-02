// Double tap, turning fingers and free-form gestures in emulated Chrome.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser, type Page } from 'playwright-core';
import { doubleTap, gesture, rotate } from '../src/index.ts';
import { along, arc, lengthOf } from '../src/polyline.ts';
import { READ_TURN, TURN_PAGE, type Turn } from './turn-page.ts';

let browser: Browser;
let page: Page;
before(async () => {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome' });
  const context = await browser.newContext({ viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true });
  page = await context.newPage();
  await page.setContent(TURN_PAGE);
});
after(() => browser.close());
const seen = () => page.evaluate<Turn>(READ_TURN);

test('a double tap is two clicks and a dblclick', async () => {
  await doubleTap(page.locator('#twice'));
  await page.waitForTimeout(400);
  assert.equal((await seen()).events, 'click,click,dblclick');
});

test('a double tap on a bare point needs to be told the page, and then works', async () => {
  await assert.rejects(doubleTap({ x: 100, y: 40 }), /a point needs a page/);
  await doubleTap({ x: 100, y: 40 }, { page });
  await page.waitForTimeout(400);
  assert.equal((await seen()).events, 'click,click,dblclick');
});

test('two fingers turn by the angle asked for, either way, and keep their distance', async () => {
  for (const degrees of [90, -45, 170]) {
    await rotate(page.locator('#dial'), { degrees });
    const { turned, gaps, most } = await seen();
    assert.equal(most, 2);
    assert.ok(Math.abs(turned - degrees) <= 2, `asked for ${degrees}, turned ${turned}`);
    assert.ok(gaps[1] - gaps[0] <= 4, `the gap went from ${gaps[0]} to ${gaps[1]} px`);
  }
});

test('a free-form gesture passes through its points in order', async () => {
  const corner = { x: 250, y: 120 };
  await gesture(page, { fingers: [[{ x: 50, y: 120 }, corner, { x: 250, y: 320 }]], duration: 400 });
  const { trail, most } = await seen();
  assert.equal(most, 1);
  assert.ok(trail.length >= 15, `${trail.length} moves`);
  const turn = trail.findIndex(([x, y]) => Math.abs(x - corner.x) <= 10 && Math.abs(y - corner.y) <= 10);
  assert.ok(turn > 0, 'the finger came by the corner');
  for (const [, y] of trail.slice(0, turn)) assert.ok(Math.abs(y - 120) <= 1, 'straight along the top first');
  for (const [x] of trail.slice(turn + 1)) assert.ok(Math.abs(x - 250) <= 1, 'then straight down');
  assert.deepEqual(trail.at(-1), [250, 320]);
});

test('a free-form gesture takes several fingers, and refuses none', async () => {
  const down = (x: number) => [
    { x, y: 150 },
    { x, y: 300 },
  ];
  await gesture(page, { fingers: [down(80), down(160), down(240)], duration: 200 });
  assert.equal((await seen()).most, 3);
  await assert.rejects(gesture(page, { fingers: [] }), /at least one finger/);
});

test('a gesture given no time still takes the finger to its last point', async () => {
  await gesture(page, {
    fingers: [
      [
        { x: 60, y: 150 },
        { x: 240, y: 300 },
      ],
    ],
    duration: 0,
  });
  assert.deepEqual((await seen()).trail.at(-1), [240, 300]);
});

test('progress along a path counts in length, not in points', () => {
  const path = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 90 },
  ];
  assert.equal(lengthOf(path), 100);
  const near = (at: { x: number; y: number }, x: number, y: number) =>
    assert.ok(Math.abs(at.x - x) < 1e-9 && Math.abs(at.y - y) < 1e-9, `${at.x},${at.y} is not ${x},${y}`);
  near(along(path)(0.05), 5, 0);
  near(along(path)(0.55), 10, 45);
  near(along(path)(1), 10, 90);
  near(along(path)(7), 10, 90);
  assert.deepEqual(along([{ x: 3, y: 4 }])(0.5), { x: 3, y: 4 });
  assert.throws(() => along([]), /at least one point/);
});

test('an arc stays on its circle and ends at the angle asked for', () => {
  const points = arc({ x: 100, y: 100 }, 50, 0, 90);
  for (const point of points) assert.ok(Math.abs(Math.hypot(point.x - 100, point.y - 100) - 50) < 1e-9);
  assert.ok(Math.abs(points.at(-1)!.x - 100) < 1e-9 && Math.abs(points.at(-1)!.y - 150) < 1e-9);
  assert.ok(points.length >= 20, `${points.length} points for a quarter turn`);
});
