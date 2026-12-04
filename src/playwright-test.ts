// The gestures as a Playwright Test fixture. A test asks for `touch` next to `page` and each gesture
// shows up as its own step in the report and in the trace:
//
//   import { test, expect } from 'playwright-touch/test';
//
//   test('the carousel moves', async ({ page, touch }) => {
//     await page.goto('/');
//     await touch.swipe(page.locator('#carousel'), { direction: 'left' });
//   });
//
// This is the one file of the package that imports Playwright Test, so a project that uses only
// `playwright-core` never loads it.
import { test as base, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import * as gestures from './index.ts';
import type { SwipeUntilOptions } from './recipes.ts';
import type {
  DirectedOptions,
  Direction,
  DragOptions,
  GestureOptions,
  PinchOptions,
  Point,
  RotateOptions,
  StrokeOptions,
} from './types.ts';

type Stroke = StrokeOptions | DirectedOptions;
type Spot = Locator | Point;
type TwoFingerOptions = { direction: Direction; distance?: number; gap?: number; duration?: number };

/** The gestures, already aimed at the test's page. */
export interface Touch {
  /** A quick touch that the browser turns into a click. */
  tap(target: Spot): Promise<void>;
  /** Two quick taps on the same place. */
  doubleTap(target: Spot): Promise<void>;
  /** Rests one finger on the target without moving. */
  longPress(target: Spot, options?: { duration?: number }): Promise<void>;
  /** A stroke that stops before the finger lifts. Across the page, or across an element. */
  swipe(options: Stroke): Promise<void>;
  swipe(target: Locator, options: Stroke): Promise<void>;
  /** A flick that leaves the content scrolling on its momentum. Across the page, or across an element. */
  fling(options: Stroke): Promise<void>;
  fling(target: Locator, options: Stroke): Promise<void>;
  /** Carries the source to the destination under one finger. */
  drag(source: Spot, destination: Spot, options?: DragOptions): Promise<void>;
  /** Two fingers spreading or closing, on the page or on an element. */
  pinch(options: PinchOptions): Promise<void>;
  pinch(target: Locator, options: PinchOptions): Promise<void>;
  /** Two fingers turning around the middle of an element. */
  rotate(target: Locator, options: RotateOptions): Promise<void>;
  /** Any gesture, given as the path of each finger. */
  gesture(options: GestureOptions): Promise<void>;
  /** Swipes until the middle of the target is in view. Resolves to the number of swipes it took. */
  swipeUntilVisible(target: Locator, options?: SwipeUntilOptions): Promise<number>;
  /** Pulls the page down from near its top. */
  pullToRefresh(options?: { distance?: number; duration?: number }): Promise<void>;
  /** A stroke that starts on an edge of the screen and comes inward. */
  edgeSwipe(options: {
    edge: 'left' | 'right' | 'top' | 'bottom';
    distance?: number;
    duration?: number;
    inset?: number;
  }): Promise<void>;
  /** Two fingers moving side by side, on the page or on an element. */
  twoFingerSwipe(options: TwoFingerOptions): Promise<void>;
  twoFingerSwipe(target: Locator, options: TwoFingerOptions): Promise<void>;
}

/** Settings of the `touch` fixture, set with `test.use({ touchOptions: { ... } })` or in the config. */
export interface TouchOptions {
  /** Draws a dot under every finger, so a video or a trace shows where the page was touched. */
  showFingers: boolean;
}

const isLocator = (value: unknown): value is Locator => !!value && typeof (value as Locator).boundingBox === 'function';
const nameOf = (target: Spot): string =>
  isLocator(target) ? String(target) : `(${Math.round(target.x)}, ${Math.round(target.y)})`;
const strokeOf = (options: Stroke): string =>
  'direction' in options
    ? `${options.direction}${options.distance === undefined ? '' : ` ${options.distance} px`}`
    : `${nameOf(options.from)} to ${nameOf(options.to)}`;

function touchOn(page: Page): Touch {
  // Boxed, so a gesture that fails is reported on the line of the test that made it.
  const step = <T>(title: string, body: () => Promise<T>) => base.step(`touch.${title}`, body, { box: true });
  // A bare point does not say which page it is on; the fixture knows.
  const pointed = (...targets: Spot[]) => (targets.every(isLocator) ? {} : { page });
  // The optional first argument: an element to act on, or the options alone for the whole page.
  const split = <O>(first: Locator | O, second?: O): [Page | Locator, O, string] =>
    second === undefined ? [page, first as O, 'page'] : [first as Locator, second, String(first)];

  return {
    tap: (target) => step(`tap ${nameOf(target)}`, () => gestures.tap(target, pointed(target))),
    doubleTap: (target) => step(`doubleTap ${nameOf(target)}`, () => gestures.doubleTap(target, pointed(target))),
    longPress: (target, options = {}) =>
      step(`longPress ${nameOf(target)}`, () => gestures.longPress(target, { ...options, ...pointed(target) })),
    swipe: (first: Locator | Stroke, second?: Stroke) => {
      const [target, options, where] = split(first, second);
      return step(`swipe ${strokeOf(options)} on ${where}`, () => gestures.swipe(target, options));
    },
    fling: (first: Locator | Stroke, second?: Stroke) => {
      const [target, options, where] = split(first, second);
      return step(`fling ${strokeOf(options)} on ${where}`, () => gestures.fling(target, options));
    },
    drag: (source, destination, options = {}) =>
      step(`drag ${nameOf(source)} to ${nameOf(destination)}`, () =>
        gestures.drag(source, destination, { ...options, ...pointed(source, destination) }),
      ),
    pinch: (first: Locator | PinchOptions, second?: PinchOptions) => {
      const [target, options, where] = split(first, second);
      return step(`pinch ×${options.scale} on ${where}`, () => gestures.pinch(target, options));
    },
    rotate: (target, options) =>
      step(`rotate ${options.degrees}° on ${String(target)}`, () => gestures.rotate(target, options)),
    gesture: (options) =>
      step(`gesture with ${options.fingers.length} finger${options.fingers.length === 1 ? '' : 's'}`, () =>
        gestures.gesture(page, options),
      ),
    swipeUntilVisible: (target, options = {}) =>
      step(`swipeUntilVisible ${String(target)}`, () => gestures.swipeUntilVisible(target, options)),
    pullToRefresh: (options = {}) => step('pullToRefresh', () => gestures.pullToRefresh(page, options)),
    edgeSwipe: (options) => step(`edgeSwipe from the ${options.edge}`, () => gestures.edgeSwipe(page, options)),
    twoFingerSwipe: (first: Locator | TwoFingerOptions, second?: TwoFingerOptions) => {
      const [target, options, where] = split(first, second);
      return step(`twoFingerSwipe ${options.direction} on ${where}`, () => gestures.twoFingerSwipe(target, options));
    },
  };
}

/** Playwright's `test` with a `touch` fixture. Combine it with your own fixtures through `mergeTests`. */
export const test = base.extend<{ touch: Touch; touchOptions: TouchOptions }>({
  touchOptions: [{ showFingers: false }, { option: true }],
  touch: async ({ page, touchOptions }, use) => {
    if (touchOptions.showFingers) await gestures.showTouches(page);
    await use(touchOn(page));
  },
});

export { expect };
