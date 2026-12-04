// The gestures in Chromium, through the browser's own touch input.
import { isSynthetic, performSynthetic, type Frame } from '../synthetic.ts';
import { sessionOf, type Locator, type Page } from '../session.ts';
import { along, arc } from '../polyline.ts';
import type {
  Direction,
  DirectedOptions,
  DragOptions,
  GestureOptions,
  PinchOptions,
  Point,
  RotateOptions,
  StrokeOptions,
} from '../types.ts';
import { clockAheadOf } from './clock.ts';

/** Something a finger can land on: an element, or a point in CSS pixels of the viewport. */
export type Target = Locator | Point;

const FRAME_MS = 1000 / 60;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const linear = (t: number) => t;
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const UNIT: Record<Direction, Point> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

const isLocator = (target: Target | Page): target is Locator =>
  typeof (target as Locator).boundingBox === 'function' && typeof (target as Locator).page === 'function';
const isPage = (target: Target | Page): target is Page => typeof (target as Page).viewportSize === 'function';

/**
 * The size of what the page lays itself out in, in the page's own pixels. On a page without a
 * viewport tag that is 980 px wide on a phone, not the phone's 393, and touch positions count in
 * these pixels too.
 */
const screenOf = (page: Page) => page.evaluate(() => ({ width: innerWidth, height: innerHeight }));

/** The rectangle a target covers in the viewport, after scrolling an element into view. */
async function boxOf(
  page: Page,
  target: Target | Page,
): Promise<{ x: number; y: number; width: number; height: number }> {
  if (isPage(target)) {
    return { x: 0, y: 0, ...(await screenOf(target)) };
  }
  if (isLocator(target)) {
    await target.scrollIntoViewIfNeeded();
    return visiblePart(page, target);
  }
  return { x: target.x, y: target.y, width: 0, height: 0 };
}

/**
 * The part of an element that is on screen, without scrolling. An element taller than the screen
 * is only touched where it can be seen, so its middle is the middle of that part.
 */
async function visiblePart(
  page: Page,
  target: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const whole = await target.boundingBox();
  if (!whole) throw new Error('playwright-touch: the element is not visible, so there is nothing to touch.');
  // An element in a frame is also cut off by the frame's own edges, which only the frame knows.
  // What it shows of the element is measured there and carried over to the page's coordinates.
  const shown = await target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return {
      left: Math.max(box.left, 0) - box.left,
      top: Math.max(box.top, 0) - box.top,
      right: Math.min(box.right, innerWidth) - box.left,
      bottom: Math.min(box.bottom, innerHeight) - box.top,
    };
  });
  const box = {
    x: whole.x + shown.left,
    y: whole.y + shown.top,
    width: shown.right - shown.left,
    height: shown.bottom - shown.top,
  };
  if (box.width <= 0 || box.height <= 0)
    throw new Error('playwright-touch: the element is not on screen, so there is nothing to touch.');
  const screen = await screenOf(page);
  const left = Math.max(box.x, 0);
  const top = Math.max(box.y, 0);
  const right = Math.min(box.x + box.width, screen.width);
  const bottom = Math.min(box.y + box.height, screen.height);
  if (right <= left || bottom <= top)
    throw new Error('playwright-touch: the element is not on screen, so there is nothing to touch.');
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Where a finger should land on a target, after checking that the target is what it would touch.
 * A cookie bar or a sticky header over the element would take the touch instead, and the test
 * would go on as if the element had been touched.
 */
async function landingOn(page: Page, target: Target): Promise<Point> {
  const at = centre(await boxOf(page, target));
  if (!isLocator(target)) return at;
  const inTheWay = await target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const x = (Math.max(box.left, 0) + Math.min(box.right, innerWidth)) / 2;
    const y = (Math.max(box.top, 0) + Math.min(box.bottom, innerHeight)) / 2;
    let hit = document.elementFromPoint(x, y);
    // What is hit may sit inside a shadow tree, one level per look.
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    if (!hit) return 'nothing at all';
    // The target itself or something inside it counts as the target.
    for (let node: Node | null = hit; node; node = node.parentNode ?? (node as ShadowRoot).host ?? null)
      if (node === element) return null;
    // Something the target sits inside counts only when the target lets touches through on purpose.
    // Otherwise the target is hidden or clipped there, and its parent would take the touch.
    if (getComputedStyle(element).pointerEvents === 'none')
      for (let node: Node | null = element; node; node = node.parentNode ?? (node as ShadowRoot).host ?? null)
        if (node === hit) return null;
    const classes =
      typeof hit.className === 'string' && hit.className.trim()
        ? '.' + hit.className.trim().split(/\s+/).slice(0, 2).join('.')
        : '';
    return hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '') + classes;
  });
  if (inTheWay)
    throw new Error(`playwright-touch: the element is covered by ${inTheWay}, which would take the touch instead.`);
  // An element inside a frame can also be covered by something in the page around the frame, which
  // the frame itself cannot see: a bar of the page, or of a frame in between when frames are
  // nested. So the way up is walked one frame at a time, and at the place the finger lands each
  // page on the way must show the frame below it. A page from another site cannot be looked into
  // from here. From there on the frames are marked for a moment instead, and the outermost page is
  // asked whether it shows a marked frame at that place; a frame from another site cannot be
  // marked either, and there any frame at that place is taken for the right one.
  const mark = `touch${Date.now()}${Math.round(Math.random() * 1e6)}`;
  const framed = await target.evaluate(
    (element, { name, landing }: { name: string; landing: Point }) => {
      if (window === window.top) return { framed: false, marked: false, covered: null as string | null };
      type Holder = HTMLElement & Record<string, unknown>;
      // The frames on the way up, as far as they can be seen from here.
      const holders: Holder[] = [];
      let complete = true;
      try {
        for (let view: Window = window; view !== view.top; view = view.parent) {
          const holder = view.frameElement as Holder | null;
          if (!holder) {
            complete = false;
            break;
          }
          holders.push(holder);
        }
      } catch {
        complete = false;
      }
      // Where the inside of a frame lies in the page that holds it: past its border and padding,
      // and scaled if the frame is.
      const placing = (holder: Holder) => {
        const around = holder.getBoundingClientRect();
        const style = getComputedStyle(holder);
        return {
          left: around.left,
          top: around.top,
          inLeft: holder.clientLeft + (parseFloat(style.paddingLeft) || 0),
          inTop: holder.clientTop + (parseFloat(style.paddingTop) || 0),
          scaleX: holder.offsetWidth ? around.width / holder.offsetWidth : 1,
          scaleY: holder.offsetHeight ? around.height / holder.offsetHeight : 1,
        };
      };
      // The place to follow is the one the finger lands on. It is known in the outermost page, so
      // with all frames in sight it is brought down from there; otherwise the middle of what the
      // frame shows of the element has to do.
      const box = element.getBoundingClientRect();
      let point = {
        x: (Math.max(box.left, 0) + Math.min(box.right, innerWidth)) / 2,
        y: (Math.max(box.top, 0) + Math.min(box.bottom, innerHeight)) / 2,
      };
      if (complete) {
        point = landing;
        for (const holder of holders.slice().reverse()) {
          const at = placing(holder);
          point = { x: (point.x - at.left) / at.scaleX - at.inLeft, y: (point.y - at.top) / at.scaleY - at.inTop };
        }
      }
      for (const holder of holders) {
        holder.__playwrightTouchMark = name;
        const at = placing(holder);
        point = { x: at.left + (at.inLeft + point.x) * at.scaleX, y: at.top + (at.inTop + point.y) * at.scaleY };
        let hit = holder.ownerDocument.elementFromPoint(point.x, point.y);
        while (hit?.shadowRoot) {
          const inner = hit.shadowRoot.elementFromPoint(point.x, point.y);
          if (!inner || inner === hit) break;
          hit = inner;
        }
        if (hit !== holder) {
          const what = hit ? hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '') : 'nothing at all';
          return { framed: true, marked: complete, covered: what };
        }
      }
      return { framed: true, marked: complete, covered: null as string | null };
    },
    { name: mark, landing: at },
  );
  if (framed.covered)
    throw new Error(
      `playwright-touch: the element is in a frame that ${framed.covered} covers at that place, which would take the touch instead.`,
    );
  if (framed.framed) {
    const outside = await page.evaluate(
      ({ point, mark: name }: { point: Point; mark: string | null }) => {
        let hit = document.elementFromPoint(point.x, point.y);
        // The frame may itself sit inside a web component.
        while (hit?.shadowRoot) {
          const inner = hit.shadowRoot.elementFromPoint(point.x, point.y);
          if (!inner || inner === hit) break;
          hit = inner;
        }
        if (!hit) return 'nothing at all';
        const isFrame = hit.tagName === 'IFRAME' || hit.tagName === 'FRAME';
        if (isFrame && (name === null || (hit as Element & Record<string, unknown>).__playwrightTouchMark === name))
          return null;
        return hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '');
      },
      { point: at, mark: framed.marked ? mark : null },
    );
    if (outside)
      throw new Error(
        `playwright-touch: the element is in a frame that ${outside} covers at that place, which would take the touch instead.`,
      );
  }
  return at;
}

const centre = (box: { x: number; y: number; width: number; height: number }): Point => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
});
const pageOf = (target: Target | Page, fallback?: Page): Page => {
  if (isPage(target)) return target;
  if (isLocator(target)) return target.page();
  if (fallback) return fallback;
  throw new Error('playwright-touch: a point needs a page to belong to.');
};

interface Motion {
  /** One path per finger: position for progress 0 to 1. */
  fingers: Array<(k: number) => Point>;
  duration: number;
  ease: (t: number) => number;
  /** Rest with the fingers down before moving, in milliseconds. */
  holdBefore?: number;
  /** Rest with the fingers down after moving, so they lift at a standstill. */
  holdAfter?: number;
  /**
   * What the browser adds once the fingers lift: a click after a tap, a click and a `dblclick`
   * after the second tap of two. Real touch input brings these by itself; events made by script
   * (WebKit, Firefox) do not, so they are sent.
   */
  then?: 'click' | 'dblclick';
}

/**
 * Puts the fingers down, moves them a frame at a time and lifts them, through the browser's own
 * touch input. Every event carries its own timestamp on an even 60 Hz clock: the browser works out
 * the speed of the finger from those, so the momentum does not depend on how busy this process is.
 */
async function perform(
  page: Page,
  { fingers, duration, ease, holdBefore = 0, holdAfter = 0, then }: Motion,
): Promise<void> {
  // A page that is not on screen (a locked phone, a tab behind another) draws no frames, and the
  // browser never answers the first touch: say so instead of waiting for ever.
  if ((await page.evaluate(() => document.visibilityState)) !== 'visible') {
    throw new Error(
      'playwright-touch: the page is not on screen, so it cannot be touched. Unlock the phone, or bring the tab to the front.',
    );
  }
  if (isSynthetic(page)) {
    // The same path on the same 60 Hz grid, as a list the page plays on its own clock.
    const steps = duration > 0 ? Math.max(2, Math.round(duration / FRAME_MS)) : 0;
    const at = (k: number) => fingers.map((path) => round(path(k)));
    const frames: Frame[] = [{ at: 0, points: at(0) }];
    for (let i = 1; i <= steps; i++) frames.push({ at: holdBefore + i * FRAME_MS, points: at(ease(i / steps)) });
    // The last frame only marks when the fingers lift.
    frames.push({ at: holdBefore + steps * FRAME_MS + holdAfter, points: at(steps ? 1 : 0) });
    return performSynthetic(page, frames, then);
  }
  const cdp = await sessionOf(page);
  const points = (k: number) =>
    fingers.map((path, id) => ({ ...round(path(k)), id, radiusX: 8, radiusY: 8, force: 1 }));
  // Every event is stamped on an even 60 Hz clock, and sent when that clock says, as far as the
  // machine allows. The even stamps are what make a fling repeatable: the browser reads the
  // finger's speed from them. Sending on time matters as well. The first version slept a full
  // frame after every send, which stretched a 400 ms gesture to almost twice that on the wire, and
  // the browser, which smooths scrolling between events by their times, then dropped 15 px of a
  // swipe in about three runs out of a hundred. (Stamping each event with the time it was really
  // sent was tried too and is worse: a swipe then overshoots by 15 px more often than not.)
  const frames = Math.max(2, Math.round(duration / FRAME_MS));
  const ahead = await clockAheadOf(page);
  let clock = Date.now();
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: ReturnType<typeof points>) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints, timestamp: (clock + ahead) / 1000 });
  const wait = async (ms: number) => {
    clock += ms;
    const ahead = clock - Date.now();
    if (ahead > 0) await sleep(ahead);
  };

  await send('touchStart', points(0));
  try {
    if (holdBefore > 0) await wait(holdBefore);
    if (duration > 0) {
      for (let i = 1; i <= frames; i++) {
        await wait(FRAME_MS);
        await send('touchMove', points(ease(i / frames)));
      }
    }
    if (holdAfter > 0) await wait(holdAfter);
    clock += 1;
    await send('touchEnd', []);
  } catch (error) {
    // A gesture that broke half way must not leave a finger on the screen.
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }).catch(() => undefined);
    throw error;
  }
}

const round = (p: Point): Point => ({ x: Math.round(p.x), y: Math.round(p.y) });
const between =
  (from: Point, to: Point) =>
  (k: number): Point => ({ x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k });

/** A stroke given as from/to, or one across the visible part of a target in a direction. */
async function strokeOf(
  target: Page | Locator,
  options: StrokeOptions | DirectedOptions,
): Promise<{ page: Page; from: Point; to: Point }> {
  const page = pageOf(target);
  if ('from' in options) return { page, from: options.from, to: options.to };
  const box = await boxOf(page, target);
  const unit = UNIT[options.direction];
  const along = unit.x !== 0 ? box.width : box.height;
  const distance = options.distance ?? along * 0.6;
  const mid = centre(box);
  return {
    page,
    from: { x: mid.x - (unit.x * distance) / 2, y: mid.y - (unit.y * distance) / 2 },
    to: { x: mid.x + (unit.x * distance) / 2, y: mid.y + (unit.y * distance) / 2 },
  };
}

/**
 * A hard flick: the finger is still moving at full speed when it lifts, so the content keeps
 * scrolling on its own momentum, as it does under a thumb.
 */
export async function fling(target: Page | Locator, options: StrokeOptions | DirectedOptions): Promise<void> {
  const { page, from, to } = await strokeOf(target, options);
  await perform(page, { fingers: [between(from, to)], duration: options.duration ?? 120, ease: linear });
}

/**
 * A controlled swipe: the finger slows to a stop before it lifts, so the content moves by the
 * length of the stroke and no further.
 */
export async function swipe(target: Page | Locator, options: StrokeOptions | DirectedOptions): Promise<void> {
  const { page, from, to } = await strokeOf(target, options);
  await perform(page, { fingers: [between(from, to)], duration: options.duration ?? 400, ease: easeOut });
}

/**
 * Stops the call a newcomer writes first, `tap(page, '#more')`. JavaScript would let it through and
 * the touch would land in the middle of the page, with nothing to say why the test fails.
 */
function aimed(name: string, target: Target | Page, options: unknown): void {
  if (isPage(target) || typeof options === 'string')
    throw new Error(
      `playwright-touch: ${name} takes a locator or a point, not the page and a selector. Write ${name}(page.locator('#more')).`,
    );
}

/**
 * A quick touch that the browser turns into a click. Playwright's own `tap` needs a context created
 * with `hasTouch`, which the browser on a real phone is not; this one works in both.
 */
export async function tap(target: Target, options: { page?: Page } = {}): Promise<void> {
  aimed('tap', target, options);
  const page = pageOf(target, options.page);
  const at = await landingOn(page, target);
  await perform(page, { fingers: [() => at], duration: 0, ease: linear, holdBefore: 60, then: 'click' });
}

/** The browsers of real phones, which `connectAndroid` adds its own to. */
export const realPhones = new WeakSet<object>();

/**
 * Two quick taps on the same place. The second finger comes down while the browser still waits to
 * see whether the first tap was all there was.
 */
export async function doubleTap(target: Target, options: { page?: Page } = {}): Promise<void> {
  aimed('doubleTap', target, options);
  const page = pageOf(target, options.page);
  const at = await landingOn(page, target);
  const twice = async () => {
    await perform(page, { fingers: [() => at], duration: 0, ease: linear, holdBefore: 50, then: 'click' });
    await sleep(90);
    await perform(page, { fingers: [() => at], duration: 0, ease: linear, holdBefore: 50, then: 'dblclick' });
  };
  if (!realPhones.has(page.context())) return twice();

  // Chrome on a phone zooms on a double tap unless the page is laid out for phones, and it learns
  // that a page is from what the page draws after a finger has scrolled it or zoomed it. In a tab
  // no finger has moved yet it has not learned it, takes the double tap for a zoom, enlarges the
  // page by a fifth and gives it no click at all. The zoom itself is what teaches it, so the zoom
  // is undone and the double tap made once more. A page that is not laid out for phones zooms the
  // second time as well, which is what a double tap does there.
  const zoom = () => page.evaluate(() => window.visualViewport?.scale ?? 1);
  const before = await zoom();
  await twice();
  // A zoom is under way by now if there is one, and is over when two looks in a row agree.
  await sleep(200);
  let after = await zoom();
  if (after === before) return;
  for (let last = NaN; last !== after;) {
    await sleep(120);
    last = after;
    after = await zoom();
  }
  if (after === before) return;
  const cdp = await sessionOf(page);
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: before });
  await sleep(120);
  await twice();
}

/** Rests one finger on the target without moving, long enough for a long-press menu or a pick-up. */
export async function longPress(target: Target, options: { duration?: number; page?: Page } = {}): Promise<void> {
  aimed('longPress', target, options);
  const page = pageOf(target, options.page);
  const at = await landingOn(page, target);
  await perform(page, { fingers: [() => at], duration: 0, ease: linear, holdBefore: options.duration ?? 700 });
}

/**
 * Carries the source to the destination under one finger and lets go at a standstill. With `hold`,
 * the finger rests first, for lists that pick an item up on a long press.
 */
export async function drag(start: Target, end: Target, options: DragOptions & { page?: Page } = {}): Promise<void> {
  const page = pageOf(start, options.page ?? (isLocator(end) ? end.page() : undefined));
  // Bringing one end into view can move the other, so both are scrolled to first and measured after.
  if (isLocator(end)) await end.scrollIntoViewIfNeeded();
  if (isLocator(start)) await start.scrollIntoViewIfNeeded();
  const settled = async (target: Target): Promise<Point> =>
    isLocator(target) ? centre(await visiblePart(page, target)) : target;
  let to: Point;
  try {
    to = await settled(end);
  } catch {
    throw new Error('playwright-touch: both ends of a drag have to be on screen together, and the destination is not.');
  }
  const from = isLocator(start) ? await landingOn(page, start) : start;
  await perform(page, {
    fingers: [between(from, to)],
    duration: options.duration ?? 500,
    ease: easeInOut,
    holdBefore: options.hold ?? 0,
    holdAfter: 120,
  });
}

/**
 * Two fingers spreading (scale above 1) or closing (below 1).
 *
 * On a page, the browser zooms by exactly `scale`, where the page allows zooming. On an element,
 * two fingers travel around its centre, for maps and canvases that read the touches themselves.
 */
export async function pinch(target: Page | Locator, options: PinchOptions): Promise<void> {
  const page = pageOf(target);
  const box = await boxOf(page, target);
  const mid = centre(box);
  if (isPage(target)) {
    // Fingers given as page coordinates drift apart on their own once the page starts to zoom, so the
    // zoom runs away. The browser's own pinch takes the factor directly and lands on it.
    // The anchor is measured in what is on screen now: on a page that is already zoomed in, the
    // middle of the layout viewport can lie outside it.
    const seen = await page.evaluate(() => ({
      x: (window.visualViewport?.width ?? innerWidth) / 2,
      y: (window.visualViewport?.height ?? innerHeight) / 2,
    }));
    if (isSynthetic(page)) {
      throw new Error(
        "playwright-touch: zooming the page with a pinch needs the browser's own touch input, which only Chromium offers. Pinch an element instead, or run this test in Chromium.",
      );
    }
    const cdp = await sessionOf(page);
    const duration = options.duration ?? 400;
    const travel = Math.abs(Math.log2(options.scale)) * 400;
    const zoom = () => page.evaluate(() => window.visualViewport?.scale ?? 1);
    const before = await zoom();
    await cdp.send('Input.synthesizePinchGesture', {
      x: Math.round(seen.x),
      y: Math.round(seen.y),
      scaleFactor: options.scale,
      relativeSpeed: Math.max(200, Math.round((travel / duration) * 1000)),
      gestureSourceType: 'touch',
    });
    // Desktop Chrome on Linux, the usual CI browser, ignores the gesture without a word, and so does
    // a page that forbids zooming. Saying so beats returning as if it had worked.
    if (Math.abs(options.scale - 1) > 0.05 && Math.abs((await zoom()) - before) < 0.01) {
      throw new Error(
        'playwright-touch: the page did not zoom. Desktop Chrome on Linux does not pinch-zoom pages; elsewhere the page may forbid zooming, or it is already at the limit.',
      );
    }
    return;
  }
  // Fingers travel along a diagonal, like a thumb and a forefinger; the wider gap must fit the element.
  const wide = Math.max(40, Math.min(box.width, box.height) * 0.45);
  const [startGap, endGap] = options.scale >= 1 ? [wide / options.scale, wide] : [wide, wide * options.scale];
  const finger =
    (sign: 1 | -1) =>
    (k: number): Point => {
      const gap = startGap + (endGap - startGap) * k;
      return { x: mid.x + sign * gap * 0.6, y: mid.y - sign * gap * 0.8 };
    };
  await perform(page, {
    fingers: [finger(1), finger(-1)],
    duration: options.duration ?? 400,
    ease: easeInOut,
    holdAfter: 80,
  });
}

/**
 * Two fingers turning around the middle of an element, for maps and pictures that follow the
 * angle between the touches. The fingers keep their distance, so nothing is zoomed on the way.
 */
export async function rotate(target: Locator, options: RotateOptions): Promise<void> {
  const page = pageOf(target);
  const box = await boxOf(page, target);
  const mid = centre(box);
  const radius = Math.max(20, Math.min(box.width, box.height) * 0.3);
  // The fingers start on a diagonal, like a thumb and a forefinger.
  const finger = (startsAt: number) => along(arc(mid, radius, startsAt, startsAt + options.degrees));
  await perform(page, {
    fingers: [finger(-45), finger(135)],
    duration: options.duration ?? 500,
    ease: easeInOut,
    holdAfter: 80,
  });
}

/** Any gesture, finger by finger. The named gestures cover the usual ones; this is for the rest, a signature or a drawing. */
export async function gesture(page: Page, options: GestureOptions): Promise<void> {
  if (options.fingers.length === 0) throw new Error('playwright-touch: a gesture needs at least one finger.');
  await perform(page, {
    fingers: options.fingers.map(along),
    // Without any time to move in, the fingers would lift where they landed.
    duration: Math.max(options.duration ?? 500, FRAME_MS),
    ease: linear,
    holdBefore: options.hold ?? 0,
    holdAfter: 60,
  });
}
