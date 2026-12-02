import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { InspectorSession } from '../src/ios/inspector.ts';
import { createPage } from '../src/ios/page.ts';
import type { Path, Touch } from '../src/ios/touch.ts';

/** A phone that counts the fingers put on it, and a page that answers or does not. */
function pretend(options: { front: string; answers: boolean }) {
  const touched: Path[][] = [];
  const touch: Touch = {
    name: 'WebDriverAgent',
    perform: async (fingers) => void touched.push(fingers),
    doubleTap: async (at) => void touched.push([[{ ...at, ms: 0 }]]),
    watch: () => () => {},
    front: async () => options.front,
    close: async () => {},
  };
  const session = {
    evaluate: async (script: string) => {
      if (!options.answers) throw new Error('playwright-touch: Safari did not answer Runtime.evaluate.');
      return script.includes('visualViewport.scale') ? { zoom: 1, inFront: true } : undefined;
    },
  } as unknown as InspectorSession;
  // The same check connectIphone() hands to the page.
  const guard = async () => {
    if ((await touch.front!()) !== 'com.apple.mobilesafari') throw new Error('Safari is not the app in front');
  };
  return { touched, page: createPage(session, touch, { x: 0, y: 47 }, undefined, guard) };
}

test('with another app in front no finger is put down, whatever the gesture', async () => {
  const phone = pretend({ front: 'com.apple.springboard', answers: true });
  await assert.rejects(phone.page.tap({ x: 100, y: 300 }), /not the app in front/);
  await assert.rejects(phone.page.longPress({ x: 100, y: 300 }), /not the app in front/);
  await assert.rejects(phone.page.doubleTap({ x: 100, y: 300 }), /not the app in front/);
  await assert.rejects(phone.page.swipe({ from: { x: 100, y: 400 }, to: { x: 100, y: 100 } }), /not the app in front/);
  await assert.rejects(phone.page.fling({ from: { x: 100, y: 400 }, to: { x: 100, y: 100 } }), /not the app in front/);
  await assert.rejects(phone.page.drag({ x: 50, y: 50 }, { x: 200, y: 300 }), /not the app in front/);
  await assert.rejects(
    phone.page.gesture({
      fingers: [
        [
          { x: 10, y: 10 },
          { x: 90, y: 90 },
        ],
      ],
    }),
    /not the app in front/,
  );
  assert.equal(phone.touched.length, 0);
});

test('a page that does not answer is not touched on a phone', async () => {
  // Safari is in front, but the tab is gone or asleep. Before, this counted as "in front".
  const phone = pretend({ front: 'com.apple.mobilesafari', answers: false });
  await assert.rejects(phone.page.tap({ x: 100, y: 300 }), /does not answer, so it is not touched/);
  await assert.rejects(
    phone.page.swipe({ from: { x: 100, y: 400 }, to: { x: 100, y: 100 } }),
    /does not answer, so it is not touched/,
  );
  assert.equal(phone.touched.length, 0);
});

test('with Safari in front and the page answering the finger goes down', async () => {
  const phone = pretend({ front: 'com.apple.mobilesafari', answers: true });
  await phone.page.tap({ x: 100, y: 300 });
  assert.equal(phone.touched.length, 1);
  // The page starts 47 points down the screen.
  assert.deepEqual([phone.touched[0]![0]![0]!.x, phone.touched[0]![0]![0]!.y], [100, 347]);
});
