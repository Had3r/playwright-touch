// Gestures named after what a person is doing, built from the plain ones: swipe until something is
// in view, pull down to refresh, come in from an edge, move with two fingers. Each works on a
// Playwright page in Chromium and on Safari, because each is made of `swipe` and `gesture`.
import { gesture, swipe } from './index.ts';
import type { SharedPage } from './index.ts';
import type { IosLocator, IosPage } from './ios/simulator.ts';
import type { Locator, Page } from './session.ts';
import type { Direction, Point } from './types.ts';

type AnyPage = Page | IosPage | SharedPage;
type AnyLocator = Locator | IosLocator;

const isSafariLocator = (target: unknown): target is IosLocator =>
  !!target && (target as IosLocator).ios === true && typeof (target as IosLocator).selector === 'string';
const pageOf = (target: AnyLocator): AnyPage => (isSafariLocator(target) ? target.page : target.page());
/** Runs a script given as text, which is the one form every kind of page takes. */
const run = <T>(page: AnyPage, script: string): Promise<T> => (page as SharedPage).evaluate<T>(script);

const UNIT: Record<Direction, Point> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
const RECT = '((r) => r && ({ x: r.x, y: r.y, width: r.width, height: r.height }))';
const viewOf = async (page: AnyPage): Promise<Box> => ({
  x: 0,
  y: 0,
  ...(await run<{ width: number; height: number }>(page, '({ width: innerWidth, height: innerHeight })')),
});
/** Where an element is in the viewport, or null while it is not on the page. */
async function boxOf(target: AnyLocator): Promise<Box | null> {
  if (isSafariLocator(target)) {
    const selector = JSON.stringify(target.selector);
    return run<Box | null>(
      target.page,
      `${RECT}(document.querySelector(${selector}) && document.querySelector(${selector}).getBoundingClientRect())`,
    );
  }
  // An element that is not there yet must not hold the loop up: lists often add it while scrolling.
  const counted = target as Locator & { count?: () => Promise<number> };
  if (typeof counted.count === 'function' && (await counted.count()) === 0) return null;
  return target.evaluate((element) => {
    const r = element.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
}
/** How far a page or a scrolling element has moved, as text that changes when it moves. */
async function positionOf(page: AnyPage, within: AnyLocator | undefined): Promise<string> {
  if (!within) return run<string>(page, '`${scrollX},${scrollY}`');
  if (isSafariLocator(within)) {
    return run<string>(
      page,
      `((e) => e ? e.scrollLeft + ',' + e.scrollTop : '')(document.querySelector(${JSON.stringify(within.selector)}))`,
    );
  }
  return within.evaluate((element) => `${element.scrollLeft},${element.scrollTop}`);
}

export interface SwipeUntilOptions {
  /** The way the finger travels. Content follows the finger, so `up` brings up what is below. Default `up`. */
  direction?: Direction;
  /** The scrolling element to swipe on. Default: the page. */
  within?: AnyLocator;
  /** The length of each stroke in pixels. Default: 60 % of the page or the element. */
  distance?: number;
  /** How many swipes to try before giving up. Default 10. */
  max?: number;
}

/**
 * Swipes until the middle of the target is inside the viewport, the way a person scrolls a list to
 * find a row. Returns the number of swipes it took, 0 when the target was in view already. Fails
 * when the content stops moving or the tries run out, and says which.
 */
export async function swipeUntilVisible(target: AnyLocator, options: SwipeUntilOptions = {}): Promise<number> {
  const page = pageOf(target);
  const { direction = 'up', within, distance, max = 10 } = options;
  const inView = async () => {
    const [box, view] = [await boxOf(target), await viewOf(page)];
    if (!box || box.width === 0 || box.height === 0) return false;
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    return middle.x >= 0 && middle.x <= view.width && middle.y >= 0 && middle.y <= view.height;
  };
  const settled = () => new Promise((resolve) => setTimeout(resolve, 250));

  for (let swipes = 0; ; swipes++) {
    if (await inView()) return swipes;
    if (swipes === max) {
      throw new Error(
        `playwright-touch: the target was not in view after ${max} swipe${max === 1 ? '' : 's'} ${direction}. Raise \`max\`, or check the direction.`,
      );
    }
    const before = await positionOf(page, within);
    await swipe(within ?? page, { direction, ...(distance === undefined ? {} : { distance }) });
    await settled();
    if ((await positionOf(page, within)) === before && !(await inView())) {
      throw new Error(
        `playwright-touch: the content stopped moving after ${swipes + 1} swipe${swipes ? 's' : ''} ${direction} and the target is not in view. It may be the other way, or in another scrolling element (\`within\`).`,
      );
    }
  }
}

/**
 * Pulls the page down from near its top, the gesture behind "pull to refresh". The finger comes to
 * rest before it lifts, as a thumb does. The page should be scrolled to its top first.
 */
export async function pullToRefresh(
  page: AnyPage,
  options: { distance?: number; duration?: number } = {},
): Promise<void> {
  const view = await viewOf(page);
  const from = { x: view.width / 2, y: view.height * 0.2 };
  const distance = options.distance ?? view.height * 0.5;
  await swipe(page, { from, to: { x: from.x, y: from.y + distance }, duration: options.duration ?? 600 });
}

/**
 * A stroke that starts on an edge of the screen and comes inward, as for a side drawer or a sheet
 * that is pulled up from the bottom. It starts `inset` pixels from the edge, 2 by default.
 *
 * On a real phone the outermost strip of the screen belongs to the system: in Safari on an iPhone a
 * stroke from the left or right edge goes back or forward in history and the page never sees it,
 * as under a real finger. To reach a drawer of the page there, start further in. On an iPhone 12
 * Pro with iOS 17.5 a start 2 px from the left edge went back and one 6 px from it reached the
 * page; `inset: 20` leaves room.
 */
export async function edgeSwipe(
  page: AnyPage,
  options: { edge: 'left' | 'right' | 'top' | 'bottom'; distance?: number; duration?: number; inset?: number },
): Promise<void> {
  const view = await viewOf(page);
  const inset = options.inset ?? 2;
  const inward: Record<typeof options.edge, Direction> = { left: 'right', right: 'left', top: 'down', bottom: 'up' };
  const unit = UNIT[inward[options.edge]];
  const from = {
    x: options.edge === 'left' ? inset : options.edge === 'right' ? view.width - inset : view.width / 2,
    y: options.edge === 'top' ? inset : options.edge === 'bottom' ? view.height - inset : view.height / 2,
  };
  const distance = options.distance ?? (unit.x !== 0 ? view.width : view.height) * 0.6;
  await swipe(page, {
    from,
    to: { x: from.x + unit.x * distance, y: from.y + unit.y * distance },
    ...(options.duration === undefined ? {} : { duration: options.duration }),
  });
}

/**
 * Two fingers moving side by side, for maps and embeds that keep one finger for the page and ask
 * for two to move themselves.
 */
export async function twoFingerSwipe(
  target: AnyPage | AnyLocator,
  options: { direction: Direction; distance?: number; gap?: number; duration?: number },
): Promise<void> {
  const onElement = isSafariLocator(target) || typeof (target as Locator).boundingBox === 'function';
  const page = onElement ? pageOf(target as AnyLocator) : (target as AnyPage);
  const box = onElement ? await boxOf(target as AnyLocator) : await viewOf(page);
  if (!box) throw new Error('playwright-touch: the element for a two-finger swipe is not on the page.');
  const unit = UNIT[options.direction];
  const distance = options.distance ?? (unit.x !== 0 ? box.width : box.height) * 0.5;
  const gap = options.gap ?? 80;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  // The fingers sit across the direction of travel, half the gap to each side of the middle.
  const across = { x: unit.y, y: unit.x };
  const finger = (side: 1 | -1): Point[] => {
    const start = {
      x: middle.x + (across.x * side * gap) / 2 - (unit.x * distance) / 2,
      y: middle.y + (across.y * side * gap) / 2 - (unit.y * distance) / 2,
    };
    return [start, { x: start.x + unit.x * distance, y: start.y + unit.y * distance }];
  };
  await gesture(page, { fingers: [finger(1), finger(-1)], duration: options.duration ?? 400 });
}
