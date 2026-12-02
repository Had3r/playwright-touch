import { sessionOf, type Page } from '../session.ts';

const clocks = new WeakMap<Page, { at: number; ahead: Promise<number> }>();
/**
 * How far the clock of the device the page runs on is ahead of this computer's, in milliseconds.
 * Events are stamped in the device's time. A phone on a cable keeps its own clock: one that was a
 * third of a second behind this computer got every event stamped in its future, read the stamps
 * as "now", and turned three swipes out of thirty into flings.
 *
 * The time is read in a world of its own inside the page, where a test's fake clock or a site's
 * own `Date` does not reach. It is measured again after a minute, and a failed measurement is not
 * kept.
 */
export function clockAheadOf(page: Page): Promise<number> {
  const known = clocks.get(page);
  if (known && Date.now() - known.at < 60_000) return known.ahead;
  const ahead = (async () => {
    const cdp = await sessionOf(page);
    const tree = (await cdp.send('Page.getFrameTree')) as { frameTree: { frame: { id: string } } };
    const world = (await cdp.send('Page.createIsolatedWorld', {
      frameId: tree.frameTree.frame.id,
      worldName: 'playwright-touch-clock',
    })) as { executionContextId: number };
    let best = { trip: Infinity, ahead: 0 };
    for (let i = 0; i < 4; i++) {
      const sent = Date.now();
      const answer = (await cdp.send('Runtime.evaluate', {
        expression: 'Date.now()',
        contextId: world.executionContextId,
        returnByValue: true,
      })) as { result: { value: number } };
      const back = Date.now();
      // The answer with the shortest round trip was the least delayed, so its middle is the best guess.
      if (back - sent < best.trip) best = { trip: back - sent, ahead: answer.result.value - (sent + back) / 2 };
    }
    // On the same computer the difference is the noise of the measurement, and is left at zero.
    return Math.abs(best.ahead) < 20 ? 0 : Math.round(best.ahead);
  })().catch(() => {
    clocks.delete(page);
    return 0;
  });
  clocks.set(page, { at: Date.now(), ahead });
  return ahead;
}
