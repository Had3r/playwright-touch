// Draws a dot under every finger, so that a film or a pair of eyes can see where the page was touched.
import type { Page } from './session.ts';

/**
 * The script that draws the dots, the same in every browser. It listens to the touches the page
 * really gets, so a dot is proof that a finger arrived. The dots take no touches themselves and
 * are not part of the layout.
 */
export const SHOW_TOUCHES = `(() => {
  if (window.__playwrightTouchShown) return;
  window.__playwrightTouchShown = true;
  const SIZE = 36;
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  layer.dataset.playwrightTouch = 'fingers';
  layer.style.cssText = 'position:fixed;inset:0;margin:0;padding:0;border:0;pointer-events:none;z-index:2147483647;overflow:hidden;contain:strict;background:none';
  const dots = new Map();
  const place = (dot, touch) => {
    dot.style.transform = 'translate(' + (touch.clientX - SIZE / 2) + 'px,' + (touch.clientY - SIZE / 2) + 'px)';
  };
  const down = (event) => {
    if (!layer.isConnected) (document.body || document.documentElement).appendChild(layer);
    for (const touch of event.changedTouches) {
      let dot = dots.get(touch.identifier);
      if (!dot) {
        dot = document.createElement('div');
        dot.style.cssText = 'position:absolute;left:0;top:0;width:' + SIZE + 'px;height:' + SIZE + 'px;box-sizing:border-box;border-radius:50%;background:rgba(30,120,255,.4);border:2px solid rgba(255,255,255,.95);box-shadow:0 0 0 1px rgba(0,0,0,.4);transition:opacity .25s;will-change:transform';
        layer.appendChild(dot);
        dots.set(touch.identifier, dot);
      }
      place(dot, touch);
    }
  };
  const up = (event) => {
    for (const touch of event.changedTouches) {
      const dot = dots.get(touch.identifier);
      if (!dot) continue;
      dots.delete(touch.identifier);
      // The dot stays for a moment, or a tap would be over before a film could show it.
      dot.style.opacity = '0';
      setTimeout(() => dot.remove(), 300);
    }
  };
  const quietly = { capture: true, passive: true };
  addEventListener('touchstart', down, quietly);
  addEventListener('touchmove', down, quietly);
  addEventListener('touchend', up, quietly);
  addEventListener('touchcancel', up, quietly);
})()`;

/** Shows the fingers on a Playwright page, now and on every page it goes to. */
export async function showTouches(
  page: Page & { addInitScript?(script: { content: string }): Promise<unknown> },
): Promise<void> {
  await page.addInitScript?.({ content: SHOW_TOUCHES });
  await page.evaluate<void>(`void ${SHOW_TOUCHES}`);
}
