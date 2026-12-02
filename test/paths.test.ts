// The finger paths for the simulator are plain arithmetic, so they are checked without one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anotherDevice } from '../src/ios/device.ts';
import { easeInOut, easeOut, linear, rest, through, travel } from '../src/ios/paths.ts';
import { idbTouch } from '../src/ios/touch.ts';

const FRAME = 1000 / 60;
const total = (path: { ms: number }[]) => path.reduce((sum, step) => sum + step.ms, 0);

test('an even stroke is one move, however long it is', () => {
  const path = travel({ x: 100, y: 600 }, { x: 100, y: 200 }, 100, linear);
  assert.deepEqual(path, [
    { x: 100, y: 600, ms: 0 },
    { x: 100, y: 200, ms: 100 },
  ]);
});

test('a stroke that slows down is cut into pieces of equal length, none shorter than a frame', () => {
  const path = travel({ x: 100, y: 600 }, { x: 100, y: 300 }, 400, easeOut);
  const steps = path.slice(1);
  assert.equal(steps.length, 20, '300 px in pieces of about 15 px');
  const lengths = steps.map((step, index) => path[index]!.y - step.y);
  for (const length of lengths) assert.ok(Math.abs(length - 15) < 1e-9, `a piece of ${length} px`);
  for (const step of steps) assert.ok(step.ms >= FRAME - 1e-9, `a piece of ${step.ms} ms`);
  assert.ok(steps.at(-1)!.ms > steps[0]!.ms * 3, 'the last piece takes far longer than the first');
  assert.deepEqual({ x: path.at(-1)!.x, y: path.at(-1)!.y }, { x: 100, y: 300 });
});

test('a short, slow stroke is not cut into more pieces than it has frames', () => {
  const path = travel({ x: 0, y: 0 }, { x: 600, y: 0 }, 100, easeInOut);
  assert.equal(path.length - 1, Math.floor(100 / FRAME));
});

test('rests before and after a stroke are moves to the same place', () => {
  const path = travel({ x: 10, y: 10 }, { x: 10, y: 110 }, 300, easeInOut, 500, 120);
  assert.deepEqual(path[1], { x: 10, y: 10, ms: 500 });
  assert.deepEqual(path.at(-1), { x: 10, y: 110, ms: 120 });
  assert.ok(total(path) >= 500 + 300 + 120 - 1);
  assert.deepEqual(rest({ x: 5, y: 6 }, 700), [
    { x: 5, y: 6, ms: 0 },
    { x: 5, y: 6, ms: 700 },
  ]);
});

test('a WebDriverAgent for another simulator is told apart by name and by system', () => {
  const wanted = { name: 'iPhone 17', system: '26.5' };
  assert.equal(anotherDevice({ name: 'iPhone 17', system: '26.5' }, wanted), null);
  assert.equal(anotherDevice({ name: 'iPhone 17', system: '26.4' }, wanted), 'iPhone 17 with iOS 26.4');
  // A phone is wanted by its system alone: an old WebDriverAgent tells the name its owner gave it.
  assert.equal(anotherDevice({ name: "Anna's iPhone", system: '15.8' }, { name: '', system: '15.8' }), null);
  assert.equal(
    anotherDevice({ name: 'iPhone', system: '17.4' }, { name: '', system: '17.5.1' }),
    'iPhone with iOS 17.4',
  );
  assert.equal(anotherDevice({ name: 'iPad Air', system: '26.5' }, wanted), 'iPad Air with iOS 26.5');
  // An answer that leaves something out is not a reason to refuse.
  assert.equal(anotherDevice({ system: '' }, wanted), null);
  assert.equal(anotherDevice({ name: 'iPhone 17', system: '26.4' }, { name: 'iPhone 17', system: '' }), null);
});

test('through idb a slanted stroke is still a straight line, and a bent one is refused', async () => {
  const calls: string[][] = [];
  const touch = idbTouch(async (...args) => {
    calls.push(args);
    return '';
  }, 'none');
  // The points of an eased stroke are worked out, so they miss the line by a hair.
  await touch.perform([travel({ x: 31, y: 617 }, { x: 203, y: 149 }, 400, easeOut)]);
  await touch.perform([
    through(
      [
        { x: 12, y: 40 },
        { x: 301, y: 233 },
      ],
      300,
    ),
  ]);
  assert.deepEqual(
    calls.map((call) => call.slice(0, 6)),
    [
      ['ui', 'swipe', '31', '617', '203', '149'],
      ['ui', 'swipe', '12', '40', '301', '233'],
    ],
  );
  const bent = through(
    [
      { x: 50, y: 120 },
      { x: 250, y: 120 },
      { x: 250, y: 320 },
    ],
    400,
  );
  await assert.rejects(touch.perform([bent]), /not a straight line needs WebDriverAgent/);
  assert.equal(calls.length, 2);
});
