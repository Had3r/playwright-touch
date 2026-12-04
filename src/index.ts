// The public face of the package. Each gesture and measurement is offered once and works on a
// Playwright page in Chromium, on Chrome on an Android phone, and on Safari in an iPhone simulator.
import type { Locator, Page } from './session.ts';
import type { IosLocator, IosPage } from './ios/simulator.ts';
import * as chrome from './chromium/gestures.ts';
import type { Target } from './chromium/gestures.ts';
import * as measuring from './measure.ts';
import * as showing from './show.ts';
import type { Film, MeasuredPage, Vitals } from './measure.ts';
import type {
  DirectedOptions,
  DragOptions,
  GestureOptions,
  PinchOptions,
  Point,
  RotateOptions,
  StrokeOptions,
} from './types.ts';

export type {
  Direction,
  DirectedOptions,
  DragOptions,
  GestureOptions,
  PinchOptions,
  Point,
  RotateOptions,
  StrokeOptions,
} from './types.ts';
export type { Target } from './chromium/gestures.ts';
export { steadyScrollArgs } from './chromium/steady.ts';
export { isSynthetic } from './synthetic.ts';
export { edgeSwipe, pullToRefresh, swipeUntilVisible, twoFingerSwipe } from './recipes.ts';
export type { SwipeUntilOptions } from './recipes.ts';

// Safari on iOS has no Playwright page. Its page and locators are told apart here, so the same
// calls work on both.
const isSafari = (target: unknown): target is IosPage =>
  !!target && (target as IosPage).ios === true && typeof (target as IosPage).goto === 'function';
const isSafariLocator = (target: unknown): target is IosLocator =>
  !!target && (target as IosLocator).ios === true && typeof (target as IosLocator).selector === 'string';
const safariTarget = (target: IosLocator | Point): string | Point =>
  isSafariLocator(target) ? target.selector : target;

/**
 * What Chrome's and Safari's pages have in common. A script whose page is typed like this runs on
 * both: an emulated or real Android phone through Playwright, and Safari in an iPhone simulator.
 */
export interface SharedPage {
  goto(url: string): Promise<unknown>;
  evaluate<T>(pageFunction: () => T | Promise<T>): Promise<T>;
  /** A script given as text, for code that must be the same in every browser. */
  evaluate<T>(script: string): Promise<T>;
  locator(selector: string): Locator | IosLocator;
}

/** Anything a stroke can go across: a page or an element, in either browser. */
type Surface = Page | Locator | IosPage | IosLocator | SharedPage;
/** A page given alongside a bare point, to say which page the point is on. */
type AnyPage = Page | IosPage | SharedPage;
/** A stroke across a Safari element is a stroke across the page with the element named in it. */
const across = (locator: IosLocator, options: StrokeOptions | DirectedOptions) =>
  'from' in options ? options : { ...options, on: locator.selector };

/**
 * A hard flick: the finger is still moving at full speed when it lifts, so the content keeps
 * scrolling on its own momentum, as it does under a thumb.
 */
export async function fling(target: Surface, options: StrokeOptions | DirectedOptions): Promise<void> {
  if (isSafari(target)) return target.fling(options);
  if (isSafariLocator(target)) return target.page.fling(across(target, options));
  return chrome.fling(target as Page | Locator, options);
}

/**
 * A controlled swipe: the finger slows to a stop before it lifts, so the content moves by the
 * length of the stroke and no further.
 */
export async function swipe(target: Surface, options: StrokeOptions | DirectedOptions): Promise<void> {
  if (isSafari(target)) return target.swipe(options);
  if (isSafariLocator(target)) return target.page.swipe(across(target, options));
  return chrome.swipe(target as Page | Locator, options);
}

/**
 * A quick touch that the browser turns into a click. Playwright's own `tap` needs a context created
 * with `hasTouch`, which the browser on a real phone is not; this one works in both.
 */
export async function tap(target: Target | IosLocator, options: { page?: AnyPage } = {}): Promise<void> {
  if (isSafariLocator(target)) return target.page.tap(target.selector);
  if (isSafari(options.page)) return options.page.tap(target as Point);
  return chrome.tap(target, { page: options.page as Page | undefined });
}

/**
 * Two quick taps on the same place, which browsers report as a `dblclick` and some pages answer by
 * zooming in.
 */
export async function doubleTap(target: Target | IosLocator, options: { page?: AnyPage } = {}): Promise<void> {
  if (isSafariLocator(target)) return target.page.doubleTap(target.selector);
  if (isSafari(options.page)) return options.page.doubleTap(target as Point);
  return chrome.doubleTap(target, { page: options.page as Page | undefined });
}

/** Rests one finger on the target without moving, long enough for a long-press menu or a pick-up. */
export async function longPress(
  target: Target | IosLocator,
  options: { duration?: number; page?: AnyPage } = {},
): Promise<void> {
  if (isSafariLocator(target)) return target.page.longPress(target.selector, options);
  if (isSafari(options.page)) return options.page.longPress(target as Point, options);
  return chrome.longPress(target, { duration: options.duration, page: options.page as Page | undefined });
}

/**
 * Carries the source to the destination under one finger and lets go at a standstill. With `hold`,
 * the finger rests first, for lists that pick an item up on a long press.
 */
export async function drag(
  source: Target | IosLocator,
  destination: Target | IosLocator,
  options: DragOptions & { page?: AnyPage } = {},
): Promise<void> {
  const safari = isSafariLocator(source)
    ? source.page
    : isSafariLocator(destination)
      ? destination.page
      : isSafari(options.page)
        ? options.page
        : null;
  if (safari) {
    return safari.drag(
      safariTarget(source as IosLocator | Point),
      safariTarget(destination as IosLocator | Point),
      options,
    );
  }
  return chrome.drag(source as Target, destination as Target, { ...options, page: options.page as Page | undefined });
}

/**
 * Two fingers spreading (scale above 1) or closing (below 1).
 *
 * On a page, the browser zooms by `scale`, where the page allows zooming. On an element, two
 * fingers travel around its centre, for maps and canvases that read the touches themselves.
 */
export async function pinch(target: Surface, options: PinchOptions): Promise<void> {
  if (isSafari(target)) return target.pinch(null, options);
  if (isSafariLocator(target)) return target.page.pinch(target.selector, options);
  return chrome.pinch(target as Page | Locator, options);
}

/**
 * Two fingers turning around the middle of an element, for maps and pictures that follow the
 * angle between the touches. Positive degrees turn clockwise.
 */
export async function rotate(target: Locator | IosLocator, options: RotateOptions): Promise<void> {
  if (isSafariLocator(target)) return target.page.rotate(target.selector, options);
  return chrome.rotate(target, options);
}

/**
 * Any gesture, finger by finger: each finger lands on its first point, passes through the others
 * at an even pace and lifts on the last. For what the named gestures do not cover, a signature or
 * a drawing.
 */
export async function gesture(page: AnyPage, options: GestureOptions): Promise<void> {
  if (isSafari(page)) return page.gesture(options);
  return chrome.gesture(page as Page, options);
}

/**
 * Draws a dot under every finger from now on, also on the pages gone to later. The dots follow the
 * touches the page really gets, so they show in a film and tell where a gesture landed.
 */
export async function showTouches(page: AnyPage): Promise<void> {
  if (isSafari(page)) return page.showTouches();
  return showing.showTouches(page as Page);
}

export { connectAndroid, type AndroidPhone } from './android.ts';
export type { Film, Frame, Vitals } from './measure.ts';
export { longestPauseOf } from './measure.ts';

/**
 * Starts collecting metrics on the page. Call it before the navigation that should be measured,
 * then read at any time. In Safari the collector can start late, so the order does not matter.
 */
export async function watchVitals(page: MeasuredPage | IosPage | SharedPage): Promise<{ read(): Promise<Vitals> }> {
  if (isSafari(page)) return { read: () => page.vitals() };
  return measuring.watchVitals(page as MeasuredPage);
}

/**
 * Opens the address the way a first-time visitor gets it, without the HTTP cache, and returns the
 * metrics. Nothing is deleted, so on a real phone the owner's cache, cookies and sign-ins stay.
 */
export async function coldLoad(
  page: MeasuredPage | IosPage | SharedPage,
  url: string,
  options: { settle?: number; timeout?: number } = {},
): Promise<Vitals> {
  return isSafari(page) ? page.coldLoad(url, options) : measuring.coldLoad(page as MeasuredPage, url, options);
}

/** Records what the screen shows while `action` runs, and for `settle` milliseconds after. */
export async function film(
  page: MeasuredPage | IosPage | SharedPage,
  action: () => Promise<unknown>,
  options: { settle?: number } = {},
): Promise<Film> {
  return isSafari(page) ? page.film(action, options) : measuring.film(page as MeasuredPage, action, options);
}
export { rate, writeComparison, writeReport, type Comparison, type Rating, type Report, type Run } from './report.ts';
export { connectSimulator, type IosLocator, type IosPage, type IosSimulator } from './ios/simulator.ts';
export { connectIphone, type IosPhone } from './ios/iphone.ts';
export { findOverflow, findSmallTargets, type Overflow, type SmallTarget } from './layout.ts';
