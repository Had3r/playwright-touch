import { sessionOf, type Page } from './session.ts';

/** What a page that can be measured adds to the gestures' page. Any Playwright `Page` fits. */
export interface MeasuredPage extends Page {
  addInitScript(script: { content: string }): Promise<unknown>;
  goto(
    url: string,
    options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit'; timeout?: number },
  ): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
}

/** Field-style metrics read in the page itself, in milliseconds unless said otherwise. A metric the page has not produced is null. */
export interface Vitals {
  /** Time to first byte of the document. */
  ttfb: number | null;
  /** First contentful paint. */
  fcp: number | null;
  /** Largest contentful paint so far. */
  lcp: number | null;
  /** Cumulative layout shift: the worst burst of shifts, as a unitless score. Null where the browser does not report shifts, as in Safari. */
  cls: number | null;
  /** The slowest interaction so far, from input to the next paint. With few interactions this is the page's INP. Null with `interactions` above zero means every one was answered in under 16 ms, too fast for the browser to list. */
  inp: number | null;
  /** How many interactions were seen. */
  interactions: number;
  /** Main-thread tasks longer than 50 ms. Null where the browser does not report them, as in Safari. */
  longTasks: number | null;
  /** Time those tasks spent over 50 ms, summed. */
  blocked: number | null;
}

// Runs in the page before any of its own scripts. Kept as text so it is the same on every page and
// survives navigations.
export const COLLECTOR = `(() => {
  if (window.__playwrightTouchVitals) return;
  const can = (type) => (PerformanceObserver.supportedEntryTypes || []).includes(type);
  const v = (window.__playwrightTouchVitals = { fcp: null, lcp: null, cls: can('layout-shift') ? 0 : null, longTasks: can('longtask') ? 0 : null, blocked: can('longtask') ? 0 : null, slow: {} });
  const watch = (type, each, extra) => {
    try { new PerformanceObserver((list) => list.getEntries().forEach(each)).observe(Object.assign({ type, buffered: true }, extra)); } catch (_) {}
  };
  watch('paint', (e) => { if (e.name === 'first-contentful-paint') v.fcp = e.startTime; });
  watch('largest-contentful-paint', (e) => { v.lcp = e.startTime; });
  // Shifts are counted in bursts: a burst ends after a second of calm or five seconds in all, and
  // the score is the worst burst. Shifts right after input are the user's own doing and are left out.
  let burst = 0, first = 0, last = 0;
  watch('layout-shift', (e) => {
    if (e.hadRecentInput) return;
    if (burst && e.startTime - last < 1000 && e.startTime - first < 5000) burst += e.value;
    else { burst = e.value; first = e.startTime; }
    last = e.startTime;
    if (burst > v.cls) v.cls = burst;
  });
  // Safari gives a click no interaction of its own, so a slow click handler would go unseen there;
  // such a click counts as an interaction by itself.
  watch('event', (e) => { const id = e.interactionId || (e.name === 'click' ? 'click' + Math.round(e.startTime) : 0); if (id) v.slow[id] = Math.max(v.slow[id] || 0, e.duration); }, { durationThreshold: 16 });
  watch('longtask', (e) => { v.longTasks++; v.blocked += e.duration - 50; });
})();`;

export const READ = `(() => {
  const v = window.__playwrightTouchVitals;
  if (!v) return null;
  const nav = performance.getEntriesByType('navigation')[0];
  const slow = Object.values(v.slow);
  // The browser's own count also includes touches answered too fast to be listed one by one.
  return { ttfb: nav ? nav.responseStart : null, fcp: v.fcp, lcp: v.lcp, cls: v.cls, inp: slow.length ? Math.max(...slow) : null, interactions: Math.max(slow.length, performance.interactionCount || 0), longTasks: v.longTasks, blocked: v.blocked };
})()`;

export const tidy = (vitals: Vitals): Vitals => {
  // Everything here comes out of the measured page, so nothing is trusted to be the number it should be.
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const ms = (value: unknown) => (number(value) === null ? null : Math.round(number(value)!));
  const cls = number(vitals.cls);
  return {
    ttfb: ms(vitals.ttfb),
    fcp: ms(vitals.fcp),
    lcp: ms(vitals.lcp),
    inp: ms(vitals.inp),
    interactions: ms(vitals.interactions) ?? 0,
    longTasks: ms(vitals.longTasks),
    blocked: ms(vitals.blocked),
    cls: cls === null ? null : Math.round(cls * 1000) / 1000,
  };
};

/**
 * Starts collecting metrics on the page and on every page it navigates to. Call it before the
 * navigation that should be measured, then read at any time: after the load, after a gesture.
 */
export async function watchVitals(page: MeasuredPage): Promise<{ read(): Promise<Vitals> }> {
  await page.addInitScript({ content: COLLECTOR });
  return {
    async read() {
      const vitals = await page.evaluate<Vitals | null>(READ);
      if (!vitals)
        throw new Error(
          'playwright-touch: nothing was measured on this page. Call watchVitals() before the navigation.',
        );
      return tidy(vitals);
    },
  };
}

/**
 * Opens the address the way a first-time visitor gets it: nothing from the HTTP cache and no
 * service worker in between. Nothing is deleted, so on a real phone the owner's cache, cookies and
 * sign-ins stay as they were. Connections the browser already holds open may be reused.
 */
export async function coldLoad(
  page: MeasuredPage,
  url: string,
  options: { settle?: number; timeout?: number } = {},
): Promise<Vitals> {
  const cdp = await sessionOf(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.setBypassServiceWorker', { bypass: true });
  const vitals = await watchVitals(page);
  try {
    await page.goto(url, { waitUntil: 'load', timeout: options.timeout ?? 60_000 });
    // The largest paint and late shifts often land after the load event.
    await page.waitForTimeout(options.settle ?? 2000);
    return await vitals.read();
  } finally {
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: false }).catch(() => {});
    await cdp.send('Network.setBypassServiceWorker', { bypass: false }).catch(() => {});
  }
}

/**
 * The longest time between two pictures in a row while the page was moving. The wait before the
 * motion starts is not a pause in it, and neither is what happens after the page has come to
 * rest, such as a scroll bar fading out a third of a second later. `until` is when the page last
 * scrolled, on the frames' clock; without it every frame after the first counts.
 */
export function longestPauseOf(frames: Frame[], until: number | null = null): number {
  let longest = 0;
  for (let i = 2; i < frames.length; i++) {
    const [before, now] = [frames[i - 1]!.at, frames[i]!.at];
    if (until !== null && before >= until) break;
    // A pause that begins while the page moves and ends after it stopped counts up to the stop:
    // a freeze at the very end of a fling is still a freeze.
    longest = Math.max(longest, (until === null ? now : Math.min(now, until)) - before);
  }
  return longest;
}

/** Runs in the page: notes the wall-clock time of every scroll, of the document or of anything inside it. */
export const SCROLL_WATCH = `(() => {
  window.__playwrightTouchScrolled = null;
  window.__playwrightTouchTouched = false;
  if (window.__playwrightTouchScrollWatch) return;
  window.__playwrightTouchScrollWatch = true;
  // Bringing an element into view before a gesture scrolls the page as well. Only what scrolls
  // after the first touch, wheel turn, click or key belongs to the action.
  for (const type of ['touchstart', 'wheel', 'pointerdown', 'keydown']) addEventListener(type, () => { window.__playwrightTouchTouched = true; }, { capture: true, passive: true });
  addEventListener('scroll', () => { if (window.__playwrightTouchTouched) window.__playwrightTouchScrolled = performance.timeOrigin + performance.now(); }, { capture: true, passive: true });
})()`;
export const SCROLL_READ = 'window.__playwrightTouchScrolled ?? null';

/** One picture of the screen from a film. */
export interface Frame {
  /** Milliseconds since the recording started. */
  at: number;
  jpeg: Buffer;
}
/** What the screen showed while an action ran. */
export interface Film {
  frames: Frame[];
  /** How long the recording ran, in milliseconds. */
  duration: number;
  /** The longest time between two frames in a row while the page was moving, in milliseconds. */
  longestPause: number;
  /** For how long the page kept scrolling after the first touch, wheel turn, click or key, counted from the first frame, in milliseconds. Null when no such scrolling was seen: nothing scrolled, a script did the scrolling, or it happened inside a frame. `longestPause` then covers the whole film. */
  scrolledFor: number | null;
}

const watched = new WeakSet<object>();

/**
 * Records what the screen shows while `action` runs, and for `settle` milliseconds after, so that
 * momentum and late paints are in the picture. The browser sends a frame whenever the picture
 * changes, each with the time it was drawn.
 */
export async function film(
  page: MeasuredPage,
  action: () => Promise<unknown>,
  options: { settle?: number; width?: number; quality?: number } = {},
): Promise<Film> {
  const cdp = await sessionOf(page);
  const frames: Frame[] = [];
  let origin: number | null = null;
  const onFrame = (frame: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
    const stamp = (frame.metadata.timestamp ?? Date.now() / 1000) * 1000;
    origin ??= stamp;
    frames.push({ at: Math.round(stamp - origin), jpeg: Buffer.from(frame.data, 'base64') });
    void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
  };
  cdp.on('Page.screencastFrame', onFrame);
  const started = Date.now();
  let scrolled: number | null = null;
  try {
    // The scroll bar fades out a third of a second after the page has come to rest, which would
    // show up as one long pause at the end of every film. Without it the last frame is the last motion.
    await cdp.send('Emulation.setScrollbarsHidden', { hidden: true }).catch(() => undefined);
    // Also for every page the action goes on to, so a film across a navigation still knows what
    // scrolled. Once per page: an init script cannot be taken back.
    if (!watched.has(page)) {
      watched.add(page);
      await page.addInitScript({ content: SCROLL_WATCH }).catch(() => undefined);
    }
    await page.evaluate<unknown>(SCROLL_WATCH).catch(() => undefined);
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: options.quality ?? 60,
      maxWidth: options.width ?? 360,
      maxHeight: 4000,
      everyNthFrame: 1,
    });
    await action();
    await page.waitForTimeout(options.settle ?? 1500);
    scrolled = await page.evaluate<number | null>(SCROLL_READ).catch(() => null);
  } finally {
    await cdp.send('Page.stopScreencast').catch(() => {});
    await cdp.send('Emulation.setScrollbarsHidden', { hidden: false }).catch(() => undefined);
    cdp.off('Page.screencastFrame', onFrame);
  }
  // The frames and the page's own clock both count from 1970, so they can be compared directly.
  const scrolledFor = scrolled !== null && origin !== null ? Math.max(0, Math.round(scrolled - origin)) : null;
  return {
    frames,
    duration: Date.now() - started,
    longestPause: longestPauseOf(frames, scrolledFor === null ? null : scrolledFor + 34),
    scrolledFor,
  };
}
