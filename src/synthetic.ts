// WebKit and Firefox give Playwright no channel for touch input, so there the gestures are sent to
// the page as events made by script: pointer events, touch events and, after a tap, a click. The
// page's own handlers run, which is enough for a carousel, a map or a drag-and-drop list. What the
// browser itself does with a finger does not happen: the page is not scrolled, nothing coasts and
// nothing zooms. Chromium keeps using the browser's real touch input.
import type { Page } from './session.ts';
import type { Point } from './types.ts';

type WithBrowser = { context(): { browser?: () => { browserType(): { name(): string } } | null } };
const engines = new WeakMap<Page, string>();
/** The engine behind a page: `chromium`, `webkit` or `firefox`. A page that cannot say is taken for Chromium. */
export function engineOf(page: Page): string {
  let engine = engines.get(page);
  if (!engine) {
    try {
      engine = (page as unknown as WithBrowser).context().browser?.()?.browserType().name() ?? 'chromium';
    } catch {
      engine = 'chromium';
    }
    engines.set(page, engine);
  }
  return engine;
}
/** True when gestures on this page are events made by script and not the browser's own touch input. */
export const isSynthetic = (page: Page): boolean => engineOf(page) !== 'chromium';

const warned = new Set<string>();
function warnOnce(engine: string): void {
  if (warned.has(engine) || process.env.PLAYWRIGHT_TOUCH_QUIET) return;
  warned.add(engine);
  const name = engine === 'webkit' ? 'WebKit' : engine === 'firefox' ? 'Firefox' : engine;
  process.stderr.write(
    `playwright-touch: ${name} has no touch input for Playwright, so gestures are sent as events made by script. ` +
      'Handlers on the page run; the browser does not scroll, coast or zoom. Set PLAYWRIGHT_TOUCH_QUIET=1 to hide this.\n',
  );
}

export interface Frame {
  /** Milliseconds after the fingers land. */
  at: number;
  points: Point[];
}

/**
 * Plays a gesture as script-made events: the fingers land on the first frame, move through the
 * rest on the page's own clock and lift after the last. `then` adds what a browser adds after a
 * tap.
 */
export async function performSynthetic(page: Page, frames: Frame[], then?: 'click' | 'dblclick'): Promise<void> {
  warnOnce(engineOf(page));
  await page.evaluate(
    async ({ frames, then }) => {
      const first = frames[0]!.points;
      const targets = first.map((p) => document.elementFromPoint(p.x, p.y) ?? document.body);
      const touchOf = (p: { x: number; y: number }, id: number) => {
        const init = {
          identifier: id,
          target: targets[id]!,
          clientX: p.x,
          clientY: p.y,
          pageX: p.x + scrollX,
          pageY: p.y + scrollY,
          screenX: p.x,
          screenY: p.y,
          radiusX: 8,
          radiusY: 8,
          force: 1,
        };
        try {
          return new Touch(init);
        } catch {
          // WebKit on a desktop has no Touch to construct. Handlers read the same fields off this.
          return init as unknown as Touch;
        }
      };
      const touch = (type: string, down: Touch[], changed: Touch[]) => {
        for (const target of new Set(changed.map((t) => t.target))) {
          const lists = {
            touches: down,
            targetTouches: down.filter((t) => t.target === target),
            changedTouches: changed.filter((t) => t.target === target),
          };
          let event: Event;
          try {
            event = new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, ...lists });
          } catch {
            event = new UIEvent(type, { bubbles: true, cancelable: true, composed: true, view: window });
            for (const [name, value] of Object.entries(lists)) Object.defineProperty(event, name, { value });
          }
          target.dispatchEvent(event);
        }
      };
      const pointer = (type: string, p: { x: number; y: number }, id: number) =>
        targets[id]!.dispatchEvent(
          new PointerEvent(type, {
            pointerId: id + 2,
            pointerType: 'touch',
            isPrimary: id === 0,
            clientX: p.x,
            clientY: p.y,
            screenX: p.x,
            screenY: p.y,
            bubbles: true,
            cancelable: true,
            composed: true,
            button: type === 'pointermove' ? -1 : 0,
            buttons: type === 'pointerup' ? 0 : 1,
            pressure: type === 'pointerup' ? 0 : 0.5,
            width: 16,
            height: 16,
          }),
        );
      const mouse = (type: string, p: { x: number; y: number }, detail: number) =>
        targets[0]!.dispatchEvent(
          new MouseEvent(type, { clientX: p.x, clientY: p.y, bubbles: true, cancelable: true, composed: true, detail }),
        );

      const started = performance.now();
      let last = first;
      first.forEach((p, id) => pointer('pointerdown', p, id));
      const landed = first.map(touchOf);
      touch('touchstart', landed, landed);
      for (const frame of frames.slice(1)) {
        const wait = started + frame.at - performance.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        last = frame.points;
        last.forEach((p, id) => pointer('pointermove', p, id));
        const moved = last.map(touchOf);
        touch('touchmove', moved, moved);
      }
      last.forEach((p, id) => pointer('pointerup', p, id));
      touch('touchend', [], last.map(touchOf));
      if (then) mouse('click', last[0]!, then === 'dblclick' ? 2 : 1);
      if (then === 'dblclick') mouse('dblclick', last[0]!, 2);
    },
    { frames, then },
  );
}
