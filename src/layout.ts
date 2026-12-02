import type { SharedPage } from './index.ts';

/** An element that sticks out of the page sideways. */
export interface Overflow {
  /** A short description of the element: its tag, id and classes. */
  element: string;
  /** How far past the right edge of the viewport it reaches, in CSS pixels. Negative values reach past the left edge. */
  by: number;
  /** Its own width, in CSS pixels. */
  width: number;
}

/**
 * Finds what makes the page wider than the screen, the cause of sideways scrolling on a phone.
 * Returns nothing when the page fits. Content inside its own scrolling or clipping box, like a
 * carousel, is not counted: it does not widen the page.
 */
export async function findOverflow(page: SharedPage): Promise<Overflow[]> {
  return page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth <= viewport + 1) return [];
    const clipped = (element: Element): boolean => {
      for (
        let parent = element.parentElement;
        parent && parent !== document.documentElement;
        parent = parent.parentElement
      ) {
        if (parent === document.body) continue;
        const style = getComputedStyle(parent);
        if (style.overflowX !== 'visible') {
          const box = parent.getBoundingClientRect();
          if (box.right <= viewport + 1 && box.left >= -1) return true;
        }
      }
      return false;
    };
    const found: { element: string; by: number; width: number; node: Element }[] = [];
    for (const element of Array.from(document.body.querySelectorAll('*'))) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const style = getComputedStyle(element);
      if (style.position === 'fixed' && (box.right <= 0 || box.left >= viewport)) continue;
      // Text that cannot wrap spills out of a box that itself fits; the box then holds more than it is wide.
      const spill = style.overflowX === 'visible' ? Math.max(0, box.left + element.scrollWidth - viewport) : 0;
      const past =
        box.right > viewport + 1
          ? box.right - viewport
          : box.left + scrollX < -1
            ? box.left + scrollX
            : spill > 1 && element.scrollWidth > element.clientWidth + 1
              ? spill
              : 0;
      if (!past || clipped(element)) continue;
      const classes =
        typeof element.className === 'string' && element.className.trim()
          ? '.' + element.className.trim().split(/\s+/).slice(0, 3).join('.')
          : '';
      found.push({
        element: element.tagName.toLowerCase() + (element.id ? '#' + element.id : '') + classes,
        by: Math.round(past),
        width: Math.round(box.width),
        node: element,
      });
    }
    // The outermost offenders say enough; what is inside them sticks out for the same reason.
    // A spill is reported at the innermost box that holds it; a box that is too wide, at the outermost.
    const spilling = (one: { node: Element }) => one.node.getBoundingClientRect().right <= viewport + 1;
    return found
      .filter((one) =>
        spilling(one)
          ? !found.some((other) => other !== one && one.node.contains(other.node))
          : !found.some((other) => other !== one && !spilling(other) && other.node.contains(one.node)),
      )
      .map(({ element, by, width }) => ({ element, by, width }));
  });
}

/** Something to tap that is too small for a finger, with too little room around it. */
export interface SmallTarget {
  /** A short description of the element: its tag, id and classes. */
  element: string;
  /** What it says, or how it is labelled, as far as the first forty characters. */
  text: string;
  /** Its size in CSS pixels, with its label where a checkbox or a radio button has one. */
  width: number;
  height: number;
}

/** Runs in the page. Kept free of anything from outside, because it travels there as text. */
function smallTargets(min: number): SmallTarget[] {
  const SELECTOR =
    'a[href], button, input:not([type="hidden"]), select, textarea, summary, [onclick], [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"]';
  interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
  }
  const shown = (element: Element): boolean => {
    const style = getComputedStyle(element);
    if (style.visibility !== 'visible' || style.pointerEvents === 'none') return false;
    if ((element as HTMLButtonElement).disabled) return false;
    const box = element.getBoundingClientRect();
    // One pixel or less is how text meant only for screen readers is hidden.
    return box.width > 1 && box.height > 1;
  };
  const all = Array.from(document.querySelectorAll(SELECTOR)).filter(shown);
  // A button inside a link is one thing to tap, the outer one. A plain box that listens for
  // clicks is the other way round: what is inside it is what gets tapped, and the box, a card
  // or the whole page, is left out.
  const control = (element: Element) => element.matches('a[href], button, input, select, textarea, summary, [role]');
  const targets = all.filter((one) => {
    if (!control(one) && all.some((other) => other !== one && one.contains(other))) return false;
    return !all.some((other) => other !== one && control(other) && other.contains(one));
  });
  const boxOf = (element: Element): Box => {
    const own = element.getBoundingClientRect();
    const box = { left: own.left, top: own.top, right: own.right, bottom: own.bottom };
    // A checkbox is also ticked by tapping its label, so the two count together.
    const labels = (element as HTMLInputElement).labels;
    for (const label of labels ? Array.from(labels) : []) {
      const more = label.getBoundingClientRect();
      if (more.width === 0) continue;
      box.left = Math.min(box.left, more.left);
      box.top = Math.min(box.top, more.top);
      box.right = Math.max(box.right, more.right);
      box.bottom = Math.max(box.bottom, more.bottom);
    }
    return box;
  };
  // A link in the middle of a sentence is as tall as the line, and nobody can make it taller. The
  // sentence is whatever block the link sits in, also when the link is wrapped, as a footnote
  // mark is in its raised brackets.
  const inSentence = (element: Element): boolean => {
    if (element.tagName !== 'A' || !getComputedStyle(element).display.startsWith('inline')) return false;
    let block = element.parentElement;
    while (block && getComputedStyle(block).display.startsWith('inline')) block = block.parentElement;
    if (!block) return false;
    // Only words that are not links themselves make a sentence; a row of links is a menu.
    const linked = Array.from(block.querySelectorAll('a')).reduce(
      (sum, link) => sum + (link.textContent ?? '').trim().length,
      0,
    );
    return (
      (block.textContent ?? '').replace(/\s+/g, ' ').trim().length - linked > 8 + block.querySelectorAll('a').length
    );
  };
  const boxes = targets.map(boxOf);
  const small = boxes.map((box) => Math.min(box.right - box.left, box.bottom - box.top) < min - 0.5);
  const middle = (box: Box) => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 });
  const away = (point: { x: number; y: number }, box: Box) =>
    Math.hypot(
      Math.max(box.left - point.x, 0, point.x - box.right),
      Math.max(box.top - point.y, 0, point.y - box.bottom),
    );
  const found: SmallTarget[] = [];
  targets.forEach((element, index) => {
    if (!small[index] || inSentence(element)) return;
    const centre = middle(boxes[index]!);
    // A small target with room around it is fine: a circle of the wanted size on its middle must
    // not reach another target, nor the circle of another small one.
    const crowded = boxes.some((other, at) => {
      if (at === index) return false;
      if (away(centre, other) < min / 2) return true;
      const there = middle(other);
      return small[at]! && Math.hypot(there.x - centre.x, there.y - centre.y) < min;
    });
    if (!crowded) return;
    const classes =
      typeof element.className === 'string' && element.className.trim()
        ? '.' + element.className.trim().split(/\s+/).slice(0, 3).join('.')
        : '';
    const said =
      element.getAttribute('aria-label') ||
      (element as HTMLElement).innerText ||
      (element as HTMLInputElement).value ||
      element.getAttribute('title') ||
      element.querySelector('img')?.getAttribute('alt') ||
      '';
    found.push({
      element: element.tagName.toLowerCase() + (element.id ? '#' + element.id : '') + classes,
      text: said.trim().replace(/\s+/g, ' ').slice(0, 40),
      width: Math.round(boxes[index]!.right - boxes[index]!.left),
      height: Math.round(boxes[index]!.bottom - boxes[index]!.top),
    });
  });
  return found.sort((a, b) => Math.min(a.width, a.height) - Math.min(b.width, b.height));
}

/**
 * Finds the links, buttons and form controls that are too small to hit with a finger. The measure
 * is the one in WCAG 2.2 (target size, minimum): 24 CSS pixels either way, and a smaller target
 * passes when it has that much room to itself. Links inside a sentence are left out. Pass `min: 44`
 * for the size Apple recommends, or 48 for Google's.
 */
export async function findSmallTargets(page: SharedPage, options: { min?: number } = {}): Promise<SmallTarget[]> {
  return page.evaluate<SmallTarget[]>(`(${smallTargets})(${Number(options.min ?? 24)})`);
}
