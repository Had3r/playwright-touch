// The page in Safari's front tab: read through the Web Inspector, touched through the simulator.
import {
  COLLECTOR,
  READ,
  SCROLL_READ,
  SCROLL_WATCH,
  longestPauseOf,
  tidy,
  type Film,
  type Frame,
  type Vitals,
} from '../measure.ts';
import { arc } from '../polyline.ts';
import type { Direction, GestureOptions, Point, RotateOptions } from '../types.ts';
import type { InspectorSession } from './inspector.ts';
import * as paths from './paths.ts';
import { easeInOut, easeOut, linear } from './paths.ts';
import { sleep } from './tools.ts';
import { SHOW_TOUCHES } from '../show.ts';
import type { Touch } from './touch.ts';

/** Something a finger can land on: a CSS selector, or a point in CSS pixels of the viewport. */
type Target = string | Point;

const UNIT: Record<Direction, Point> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

/** An element in Safari, named by a CSS selector. Pass it to the gestures the way a Playwright locator is passed. */
export interface IosLocator {
  readonly ios: true;
  readonly selector: string;
  readonly page: IosPage;
}

/** The page in Safari's front tab. It is read through the Web Inspector and touched through the simulator. */
export interface IosPage {
  readonly ios: true;
  /** Names an element by a CSS selector, for the gestures. */
  locator(selector: string): IosLocator;
  /** Goes to the address in the same tab and waits for the page to finish loading. */
  goto(url: string, options?: { timeout?: number }): Promise<void>;
  /** Runs a function or an expression in the page and returns its value. */
  evaluate<T>(code: string | (() => T | Promise<T>)): Promise<T>;
  /**
   * Opens the address without the HTTP cache and returns the metrics. Nothing is deleted.
   * Safari reports the paints and interactions, but not layout shift or long tasks.
   */
  coldLoad(url: string, options?: { settle?: number; timeout?: number }): Promise<Vitals>;
  /** The metrics of the current page so far. */
  vitals(): Promise<Vitals>;
  /**
   * Records the simulator's screen while `action` runs and for `settle` milliseconds after. The
   * frames show the whole screen, Safari's bars included, each with the time it arrived.
   */
  film(action: () => Promise<unknown>, options?: { settle?: number }): Promise<Film>;
  tap(target: Target): Promise<void>;
  /** Two quick taps on the same place. */
  doubleTap(target: Target): Promise<void>;
  longPress(target: Target, options?: { duration?: number }): Promise<void>;
  /** A controlled swipe: the finger slows to a stop before it lifts. Through idb it cannot slow down, so the content coasts a little. */
  swipe(options: Stroke | Directed): Promise<void>;
  /** A hard flick; the content carries on by momentum. */
  fling(options: Stroke | Directed): Promise<void>;
  /** With `hold`, the finger rests first, for lists that pick an item up on a long press. */
  drag(source: Target, destination: Target, options?: { hold?: number; duration?: number }): Promise<void>;
  /** Two fingers spreading (scale above 1) or closing on an element, or on the whole page with `null`, which zooms it. Needs WebDriverAgent. */
  pinch(target: string | null, options: { scale: number; duration?: number }): Promise<void>;
  /** Two fingers turning around the middle of an element. Needs WebDriverAgent. */
  rotate(selector: string, options: RotateOptions): Promise<void>;
  /** Any gesture, finger by finger. More than one finger, or a way that is not straight, needs WebDriverAgent. */
  gesture(options: GestureOptions): Promise<void>;
  /** Draws a dot under every finger from now on, also on the pages the tab goes to. */
  showTouches(): Promise<void>;
}
interface Stroke {
  from: Point;
  to: Point;
  duration?: number;
}
interface Directed {
  direction: Direction;
  /** A selector to stroke across; the whole viewport without one. */
  on?: string;
  distance?: number;
  duration?: number;
}

/** The page behind `session`. `origin` is where the page starts on the screen, in screen points. */
export function createPage(
  session: InspectorSession,
  touch: Touch,
  origin: Point,
  /** Called whenever the tab shows a new document. */
  arrived: () => Promise<void> = async () => {},
  /**
   * On a person's own phone a finger that misses the page lands on their home screen or in another
   * app. With this, every gesture first asks whether Safari is in front, and a page that does not
   * answer is taken for one that cannot be touched.
   */
  guard?: () => Promise<void>,
): IosPage {
  // Safari gives positions relative to what is on screen, also when the page is zoomed in: the
  // numbers then count in page pixels, each of which covers more of the screen. Measured on iOS
  // 26.5: an element 240 px from the left read 104 with the view shifted by 136. So a position is
  // enlarged by the zoom and nothing else. The zoom is read before every gesture.
  let zoom = 1;
  /** Whether the fingers are to be shown, on this page and the ones after it. */
  let shown = false;
  const look = async () => {
    await guard?.();
    const now = await session
      .evaluate<{ zoom: number; inFront: boolean }>('({ zoom: visualViewport.scale, inFront: document.hasFocus() })')
      .catch(() => null);
    // Safari's tab overview, or another app, takes every touch meant for the page.
    if (now && !now.inFront) {
      throw new Error(
        'playwright-touch: the page is not in front in Safari, so it cannot be touched. Is the tab overview open, or another app?',
      );
    }
    if (!now && guard) {
      throw new Error(
        'playwright-touch: the page does not answer, so it is not touched. Is Safari still open on the tab this opened?',
      );
    }
    zoom = now?.zoom ?? zoom;
    // The tab may have gone to another page by a tap on a link, which nobody tells us about. The
    // script does nothing where it is already there.
    if (shown) await session.evaluate(`void ${SHOW_TOUCHES}`).catch(() => undefined);
  };
  const onScreen = (point: Point): Point => ({ x: point.x * zoom + origin.x, y: point.y * zoom + origin.y });
  /** The same finger paths as in `paths.ts`, given in page positions. */
  const rest = (at: Point, duration: number) => paths.rest(onScreen(at), duration);
  const travel = (from: Point, to: Point, duration: number, ease: paths.Ease, restBefore = 0, restAfter = 0) =>
    paths.travel(onScreen(from), onScreen(to), duration, ease, restBefore, restAfter);
  const evaluate = <T>(code: string | (() => T | Promise<T>)) =>
    session.evaluate<T>(typeof code === 'string' ? code : `(${code})()`);
  /** Waits until the page has stopped scrolling: Safari may still be moving after an element was brought into view. */
  const settled = async () => {
    let last = '';
    for (let i = 0, calm = 0; i < 25 && calm < 2; i++) {
      const now = await session.evaluate<string>(
        '[scrollX, scrollY, visualViewport.offsetTop, visualViewport.pageTop].join()',
      );
      calm = now === last ? calm + 1 : 0;
      last = now;
      if (calm < 2) await sleep(60);
    }
  };
  const centreOf = async (target: Target): Promise<Point> => {
    if (typeof target !== 'string') return target;
    const found = await session.evaluate<boolean>(
      `(() => { const e = document.querySelector(${JSON.stringify(target)}); if (!e) return false; e.scrollIntoView({ block: 'center', inline: 'center' }); return true; })()`,
    );
    if (!found) throw new Error(`playwright-touch: nothing on the page matches ${target}.`);
    await settled();
    return session.evaluate<Point>(
      `(() => { const r = document.querySelector(${JSON.stringify(target)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    );
  };
  /**
   * Checks that a finger at the middle of the element would touch the element, and not a cookie
   * bar or a sticky header over it.
   */
  const uncovered = async (target: Target): Promise<void> => {
    if (typeof target !== 'string') return;
    const inTheWay = await session.evaluate<string | null>(`(() => {
      const element = document.querySelector(${JSON.stringify(target)});
      if (!element) return null;
      const box = element.getBoundingClientRect();
      const x = (Math.max(box.left, 0) + Math.min(box.right, innerWidth)) / 2;
      const y = (Math.max(box.top, 0) + Math.min(box.bottom, innerHeight)) / 2;
      let hit = document.elementFromPoint(x, y);
      while (hit && hit.shadowRoot) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
      if (!hit) return 'nothing at all';
      for (let node = hit; node; node = node.parentNode || node.host || null) if (node === element) return null;
      if (getComputedStyle(element).pointerEvents === 'none') for (let node = element; node; node = node.parentNode || node.host || null) if (node === hit) return null;
      return hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '');
    })()`);
    if (inTheWay)
      throw new Error(`playwright-touch: ${target} is covered by ${inTheWay}, which would take the touch instead.`);
  };
  /** The centre of a target as it lies now, without scrolling; it has to be on screen. */
  const whereNow = async (target: Target): Promise<Point> => {
    if (typeof target !== 'string') return target;
    const at = await session.evaluate<{ x: number; y: number; seen: boolean } | null>(
      `(() => { const e = document.querySelector(${JSON.stringify(target)}); if (!e) return null; const r = e.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; return { x, y, seen: x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight }; })()`,
    );
    if (!at) throw new Error(`playwright-touch: nothing on the page matches ${target}.`);
    if (!at.seen)
      throw new Error(`playwright-touch: ${target} is not on screen together with the other end of the drag.`);
    return { x: at.x, y: at.y };
  };
  /** The rectangle of an element after it was brought into view and the page came to rest. */
  const boxOf = async (selector: string) => {
    await centreOf(selector);
    return session.evaluate<{ x: number; y: number; width: number; height: number }>(
      `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })()`,
    );
  };
  const strokeOf = async (options: Stroke | Directed): Promise<{ from: Point; to: Point }> => {
    if ('from' in options) return options;
    const box = options.on
      ? await boxOf(options.on)
      : await session.evaluate<{ x: number; y: number; width: number; height: number }>(
          '({ x: 0, y: 0, width: visualViewport.width, height: visualViewport.height })',
        );
    const unit = UNIT[options.direction];
    const length = options.distance ?? 0.6 * (unit.x ? box.width : box.height);
    const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    return {
      from: { x: mid.x - (unit.x * length) / 2, y: mid.y - (unit.y * length) / 2 },
      to: { x: mid.x + (unit.x * length) / 2, y: mid.y + (unit.y * length) / 2 },
    };
  };
  let filming = false;
  const page: IosPage = {
    ios: true,
    locator: (selector) => ({ ios: true, selector, page }),
    async goto(url, { timeout = 30_000 } = {}) {
      // Every document has its own start time, so a new start time means a new document, also when
      // the address is the same as before.
      const before = await session
        .evaluate<{ started: number; href: string }>('({ started: performance.timeOrigin, href: location.href })')
        .catch(() => null);
      if (before) {
        // An address that differs only after the # stays in the same document; there is nothing to wait for.
        const [target, current] = [new URL(url, before.href), new URL(before.href)];
        if (
          target.href.includes('#') &&
          target.origin + target.pathname + target.search === current.origin + current.pathname + current.search
        ) {
          await session.evaluate(`void (location.href = ${JSON.stringify(target.href)})`);
          return;
        }
      }
      // Safari on iOS has no command for this, so the page is told to go there itself. The answer may
      // never come when the page is swapped for a new one, and that is fine: the loop below watches
      // for the new document.
      await session.evaluate(`void (location.href = ${JSON.stringify(url)})`).catch(() => undefined);
      for (const deadline = Date.now() + timeout; ;) {
        if (Date.now() > deadline) throw new Error(`playwright-touch: ${url} did not finish loading in ${timeout} ms.`);
        await sleep(100);
        const state = await session
          .evaluate<{ started: number; ready: string }>(
            '({ started: performance.timeOrigin, ready: document.readyState })',
          )
          .catch(() => null);
        if (state && state.ready === 'complete' && state.started !== before?.started) {
          await session.evaluate(`void ${COLLECTOR.replace(/;\s*$/, '')}`).catch(() => undefined);
          if (shown) await session.evaluate(`void ${SHOW_TOUCHES}`).catch(() => undefined);
          // A film that is running goes on watching for scrolling in the new document.
          if (filming) await session.evaluate(`void ${SCROLL_WATCH}`).catch(() => undefined);
          await arrived();
          return;
        }
      }
    },
    evaluate,
    async coldLoad(url, { settle = 2000, timeout } = {}) {
      await session.command('Network.enable');
      await session.command('Network.setResourceCachingDisabled', { disabled: true });
      try {
        await page.goto(url, { timeout });
        await sleep(settle);
        return await page.vitals();
      } finally {
        await session.command('Network.setResourceCachingDisabled', { disabled: false }).catch(() => undefined);
      }
    },
    async vitals() {
      // Safari keeps what happened before anyone listened, so the collector can start late.
      await session.evaluate(`void ${COLLECTOR.replace(/;\s*$/, '')}`);
      await sleep(50);
      const vitals = await session.evaluate<Vitals | null>(READ);
      if (!vitals) throw new Error('playwright-touch: the page could not be measured.');
      return tidy(vitals);
    },
    async film(action, { settle = 1500 } = {}) {
      const frames: Frame[] = [];
      let first = 0;
      const stop = touch.watch((jpeg) => {
        first ||= Date.now();
        frames.push({ at: Date.now() - first, jpeg });
      });
      let started = Date.now();
      let scrolled: number | null = null;
      try {
        // The stream needs a moment before its first picture; the recording counts from there.
        for (let i = 0; i < 30 && frames.length === 0; i++) await sleep(100);
        started = Date.now();
        await session.evaluate(`void ${SCROLL_WATCH}`).catch(() => undefined);
        filming = true;
        await action();
        await sleep(settle);
        scrolled = await session.evaluate<number | null>(SCROLL_READ).catch(() => null);
      } finally {
        filming = false;
        stop();
      }
      if (frames.length === 0) throw new Error(`playwright-touch: ${touch.name} sent no picture of the screen.`);
      // Frames carry the time they arrived here, the page the time it scrolled; both count from 1970.
      const scrolledFor = scrolled !== null && first ? Math.max(0, Math.round(scrolled - first)) : null;
      return {
        frames,
        duration: Date.now() - started,
        longestPause: longestPauseOf(frames, scrolledFor === null ? null : scrolledFor + 100),
        scrolledFor,
      };
    },
    async tap(target) {
      const at = await centreOf(target);
      await uncovered(target);
      await look();
      await touch.perform([rest(at, 60)]);
    },
    async doubleTap(target) {
      const at = await centreOf(target);
      await uncovered(target);
      await look();
      await touch.doubleTap(onScreen(at));
    },
    async longPress(target, { duration = 700 } = {}) {
      const at = await centreOf(target);
      await uncovered(target);
      await look();
      await touch.perform([rest(at, duration)]);
    },
    async swipe(options) {
      const { from, to } = await strokeOf(options);
      await look();
      // Through idb the finger cannot slow down, so it is given more time instead.
      await touch.perform([travel(from, to, options.duration ?? (touch.name === 'idb' ? 900 : 400), easeOut)]);
    },
    async fling(options) {
      const { from, to } = await strokeOf(options);
      await look();
      await touch.perform([travel(from, to, options.duration ?? 100, linear)]);
    },
    async drag(source, destination, { hold = 0, duration = 600 } = {}) {
      // Bringing the destination into view could move the source, so both are measured after the scrolling is done.
      await centreOf(destination);
      await centreOf(source);
      const to = await whereNow(destination);
      const from = await whereNow(source);
      await uncovered(source);
      await look();
      await touch.perform([travel(from, to, duration, easeInOut, hold, 120)]);
    },
    async pinch(target, { scale, duration = 400 }) {
      /** Two fingers on a diagonal, like a thumb and a forefinger, their gap changing by `factor`. */
      const fingers = async (factor: number) => {
        const box =
          target === null
            ? await session.evaluate<{ x: number; y: number; width: number; height: number }>(
                '({ x: 0, y: 0, width: visualViewport.width, height: visualViewport.height })',
              )
            : await boxOf(target);
        await look();
        const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        const wide = Math.max(40, Math.min(box.width, box.height) * 0.45);
        const [startGap, endGap] = factor >= 1 ? [wide / factor, wide] : [wide, wide * factor];
        const finger = (sign: 1 | -1) =>
          travel(
            { x: mid.x + sign * startGap * 0.6, y: mid.y - sign * startGap * 0.8 },
            { x: mid.x + sign * endGap * 0.6, y: mid.y - sign * endGap * 0.8 },
            duration,
            easeOut,
            0,
            80,
          );
        await touch.perform([finger(1), finger(-1)]);
      };
      if (target !== null) {
        await fingers(scale);
        // Two fingers closing on an element that does not take them close on the page instead, and
        // on a page that cannot get smaller Safari answers that by opening its tab overview.
        if (scale < 1 && !(await session.evaluate<boolean>('document.hasFocus()').catch(() => true))) {
          throw new Error(
            `playwright-touch: ${target} did not take the pinch, so Safari opened its tab overview. Elements that handle two fingers themselves prevent that.`,
          );
        }
        return;
      }

      // On the page, Safari itself decides how much two fingers zoom, and it is less than their
      // gap changes: asked for 2, the page went to 1.58. So the zoom is read after each pinch and
      // what is missing is pinched again, at most twice more. A page that will not zoom stays put.
      const zoomNow = () => session.evaluate<number>('visualViewport.scale');
      // The page is as small as it gets when all of its width is on screen. Two fingers closing
      // on it then do not zoom: Safari opens the tab overview, which takes every touch after that.
      // So a pinch never asks for less than the smallest zoom, and at the smallest it is refused.
      const smallest = await session.evaluate<number>(
        'visualViewport.scale * Math.min(1, visualViewport.width / document.documentElement.clientWidth)',
      );
      const wanted = Math.max((await zoomNow()) * scale, smallest);
      if (scale < 1 && (await zoomNow()) <= smallest * 1.01) {
        throw new Error('playwright-touch: the page did not zoom. It is already as small as it gets.');
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        const missing = wanted / (await zoomNow());
        if (Math.abs(missing - 1) < 0.04) return;
        // The fingers travel further than the zoom they get, by about this much.
        const factor = missing > 1 ? 1 + (missing - 1) * 1.7 : 1 / (1 + (1 / missing - 1) * 1.7);
        const before = await zoomNow();
        await fingers(Math.min(4, Math.max(0.25, factor)));
        await sleep(500);
        if (Math.abs((await zoomNow()) - before) < 0.005) {
          // Nothing moved at all: the same refusal as in Chrome, so that one script behaves alike
          // in both. If it moved before and now stopped, the page has reached its limit, and that
          // is as far as a pinch goes.
          if (attempt === 0)
            throw new Error(
              'playwright-touch: the page did not zoom. The page may forbid zooming, or it is already at the limit.',
            );
          return;
        }
      }
    },
    async rotate(selector, { degrees, duration = 500 }) {
      const box = await boxOf(selector);
      await look();
      const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const radius = Math.max(20, Math.min(box.width, box.height) * 0.3);
      const finger = (startsAt: number) =>
        paths.through(arc(mid, radius, startsAt, startsAt + degrees).map(onScreen), duration, 0, 80);
      await touch.perform([finger(-45), finger(135)]);
    },
    async gesture({ fingers, duration = 500, hold = 0 }) {
      if (fingers.length === 0) throw new Error('playwright-touch: a gesture needs at least one finger.');
      await look();
      await touch.perform(
        fingers.map((points) => paths.through(points.map(onScreen), Math.max(duration, 17), hold, 60)),
      );
    },
    async showTouches() {
      shown = true;
      await session.evaluate(`void ${SHOW_TOUCHES}`);
    },
  };
  return page;
}
