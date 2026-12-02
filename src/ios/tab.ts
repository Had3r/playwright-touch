// The Safari tab the package works in: one of its own, never one the user had open.
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Point } from '../types.ts';
import type { InspectablePage, InspectorSession, WebInspector } from './inspector.ts';
import { simctl, sleep } from './tools.ts';
import type { Touch } from './touch.ts';

/** A tab that answers, and where on the screen its page starts, in screen points. */
export interface Tab {
  session: InspectorSession;
  origin: Point;
}

// Safari forgets a window's name when the tab goes to another site, so the name alone does not
// find the tab again. Every document also has its own start time, to the millisecond.
// The start time of the document our tab shows is written down, and a tab showing that very
// document is ours.
const noteOf = (udid: string) => join(tmpdir(), `playwright-touch-${udid}.json`);
const remembered = (udid: string): number | null => {
  try {
    return (JSON.parse(readFileSync(noteOf(udid), 'utf8')) as { started?: number }).started ?? null;
  } catch {
    return null;
  }
};

/** How the tab to work in gets opened, which differs between a simulator and a phone. */
export interface Opener {
  /** The address of the page the tab starts on. */
  url: string;
  /** Has Safari open that address in a new tab. */
  open(): Promise<void>;
  /** Makes the page that loaded there report touches, where it does not do so by itself. */
  prepare?(session: InspectorSession): Promise<void>;
  /**
   * On a person's own phone the other tabs are theirs. With this set, a tab is only looked into
   * when it is on the start address, which no tab of theirs is, and belongs to Safari.
   */
  ownOnly?: boolean;
  /** Whether Safari is the application in front, where the device can be asked. */
  inFront?(): Promise<boolean>;
  /** Called after the tab was opened, before waiting for it: refuses with a reason when it cannot show up. */
  expect?(): Promise<void>;
  /**
   * Called when the tab was opened and the Web Inspector still does not list it. Safari on a phone
   * does not always announce a tab that another app asked it to open; starting Safari again does.
   */
  revive?(): Promise<void>;
  close(): void;
}

/** A page of our own, served from this computer, which a simulator can reach. */
export async function servedStart(udid: string): Promise<Opener> {
  const start = createServer((_request, response) => {
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>playwright-touch</title><body style="margin:0;height:100vh"><script>addEventListener("touchstart",(e)=>{window.__touch={x:e.touches[0].clientX,y:e.touches[0].clientY}},{passive:true})</script>',
      );
  });
  await new Promise<void>((resolve) => start.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(start.address() as { port: number }).port}/`;
  return {
    url,
    open: async () => void (await simctl('openurl', udid, url)),
    close: () => void start.close(),
  };
}

/** Writes down which document the tab shows now, so that the next connection can recognise the tab. */
export async function remember(session: InspectorSession, udid: string): Promise<void> {
  try {
    // Only the start time is kept. The address would say where the tab has been.
    const started = await session.evaluate<number>('performance.timeOrigin');
    writeFileSync(noteOf(udid), JSON.stringify({ started }), { mode: 0o600 });
  } catch {
    // Not being able to write it down costs one more tab next time, nothing else.
  }
}

/**
 * Opens the tab to work in, or takes over the one an earlier connection left, and finds out where
 * on the screen the page starts by touching it once.
 */
export async function openTab(
  inspector: WebInspector,
  touch: Touch,
  udid: string,
  deviceName: string,
  opener?: Opener,
): Promise<Tab> {
  // A page of our own opens the tab we will work in, or takes over the tab an earlier connection
  // left. It also tells where on the screen the page starts.
  const start = opener ?? (await servedStart(udid));
  const startUrl = start.url;
  /**
   * One touch at a known place on the screen, read back in page coordinates. Null when it did not
   * arrive. The finger is only put down when the page says it is the one on screen and, where the
   * device can be asked, Safari is the application in front: a touch that misses the page would
   * land on whatever else is showing.
   */
  const locate = async (candidate: InspectorSession): Promise<Point | null> => {
    const screen = await candidate.evaluate<{ w: number; h: number; shown: boolean }>(
      "(window.__touch = null, { w: screen.width, h: screen.height, shown: document.visibilityState === 'visible' && document.hasFocus() })",
    );
    if (!screen.shown || (start.inFront && !(await start.inFront()))) return null;
    const probe = { x: Math.round(screen.w / 2), y: Math.round(screen.h / 2) };
    await touch.perform([
      [
        { ...probe, ms: 0 },
        { ...probe, ms: 60 },
      ],
    ]);
    for (let i = 0; i < 20; i++) {
      const seen = await candidate.evaluate<Point | null>('window.__touch ?? null');
      if (seen) return { x: probe.x - seen.x, y: probe.y - seen.y };
      await sleep(100);
    }
    return null;
  };
  /** The tab left by an earlier connection, if it is still there and in front. */
  const earlierTab = async (): Promise<Tab | null> => {
    await sleep(500);
    inspector.refresh();
    await sleep(500);
    // Safari numbers its tabs as it opens them, and ours is among the newest. Looking at the
    // oldest first, as this once did, stopped finding it after a dozen tabs, and every connection
    // then opened one more.
    const known = remembered(udid);
    // On a phone only tabs on the start address are candidates, and they are picked out before the
    // twelve newest are taken, or a dozen tabs of the owner's would hide ours.
    const ours = (listed: InspectablePage) =>
      !start.ownOnly || (listed.url.startsWith(startUrl) && listed.bundle === 'com.apple.mobilesafari');
    const newestFirst = inspector
      .pages()
      .filter(ours)
      .sort((a, b) => Number(b.id) - Number(a.id));
    for (const listed of newestFirst.slice(0, 12)) {
      let candidate: InspectorSession | undefined;
      try {
        candidate = await inspector.attach(listed);
        const shows = await candidate.evaluate<{ name: string; started: number }>(
          '({ name: window.name, started: performance.timeOrigin })',
        );
        // On a phone the start page lives on the phone itself, and Safari does not open a second
        // tab for an address it already shows. A tab on that page is therefore ours, named or not.
        const onStart = !!start.ownOnly && listed.url.startsWith(startUrl);
        if (shows.name === 'playwright-touch' || shows.started === known || onStart) {
          await candidate.evaluate(`void (location.href = ${JSON.stringify(startUrl)})`).catch(() => undefined);
          for (let i = 0; i < 40; i++) {
            await sleep(100);
            if (
              await candidate
                .evaluate<boolean>(
                  // A tab that was already on the start page loads it afresh, so a new document is waited for.
                  `location.href.startsWith(${JSON.stringify(startUrl)}) && document.readyState === 'complete' && performance.timeOrigin !== ${shows.started}`,
                )
                .catch(() => false)
            )
              break;
          }
          await start.prepare?.(candidate);
          const found = await locate(candidate);
          if (found) {
            await candidate.evaluate("void (window.name = 'playwright-touch')").catch(() => undefined);
            await remember(candidate, udid);
            return { session: candidate, origin: found };
          }
          // The tab is there but not in front, so touches go elsewhere. It gives its name back and
          // goes to an empty page, or every later connection would try it first and fail the same way.
          await candidate.evaluate("void (window.name = '', location.replace('about:blank'))").catch(() => undefined);
        }
        candidate.close();
      } catch {
        candidate?.close();
      }
    }
    return null;
  };
  try {
    const earlier = await earlierTab();
    if (earlier) return earlier;
    // Only a tab that was not there a moment ago is the one this opens.
    inspector.refresh();
    await sleep(300);
    const before = new Set(inspector.pages().map((listed) => `${listed.app}/${listed.id}`));
    await start.open();
    await start.expect?.();
    const isNew = (listed: InspectablePage) =>
      listed.url.startsWith(startUrl) && !before.has(`${listed.app}/${listed.id}`);
    const opened = start.revive
      ? await inspector.waitForPage(isNew, 6000).catch(async () => {
          await start.revive!();
          return inspector.waitForPage((listed) => listed.url.startsWith(startUrl), 30_000);
        })
      : await inspector.waitForPage(isNew, 30_000);
    const session = await inspector.attach(opened);
    // The page is written into only once it has finished loading, or the load would wipe it.
    for (let i = 0; i < 50; i++) {
      if (await session.evaluate<boolean>("document.readyState === 'complete'").catch(() => false)) break;
      await sleep(100);
    }
    await start.prepare?.(session);
    // The name stays with the tab across navigations, so the next connection can find it again.
    await session.evaluate("void (window.name = 'playwright-touch')");
    const origin = await locate(session);
    if (!origin) {
      throw new Error(
        `playwright-touch: a touch through ${touch.name} did not reach the page in ${deviceName}. Is something covering Safari, or is WebDriverAgent running for a different device?`,
      );
    }
    await remember(session, udid);
    return { session, origin };
  } finally {
    start.close();
  }
}
