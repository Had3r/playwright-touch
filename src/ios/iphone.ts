// Safari on a real iPhone on the cable: pages are read through the Web Inspector, which the phone
// offers to a Mac its owner trusted, and touched through WebDriverAgent running on the phone.
import { WebInspector } from './inspector.ts';
import { createPage, type IosPage } from './page.ts';
import { openTab, type Opener } from './tab.ts';
import { sleep } from './tools.ts';
import { webDriverAgent } from './touch.ts';
import { forward, iphones, lockdown } from './usbmux.ts';

const SAFARI = 'com.apple.mobilesafari';

/** Safari on an iPhone on the cable, joined through `connectIphone()`. */
export interface IosPhone {
  /** The model, as Apple numbers it ("iPhone13,3"). The name its owner gave the phone is not read. */
  model: string;
  /** The iOS version it runs. */
  system: string;
  touch: 'WebDriverAgent';
  /** Whether Safari had to be started again to get the tab, which only happens when `restartSafari` allows it. */
  restartedSafari: boolean;
  page: IosPage;
  /** Disconnects. Safari keeps running and the tab goes back to its start page, to be taken over next time. */
  close(): Promise<void>;
}

/**
 * Joins Safari on an iPhone connected by cable. The phone has to be unlocked, trust this Mac, have
 * Web Inspector switched on (Settings, Safari, Advanced) and have WebDriverAgent running on it.
 *
 * Only a tab this opens itself is worked in. The owner's other tabs are not attached to, read or
 * touched. Safari does not always announce a new tab while it is running; with `restartSafari` it
 * is then closed and opened again once, which reloads the owner's pages. Without it the connection
 * fails with a message that says so.
 */
export async function connectIphone(options: { udid?: string; restartSafari?: boolean } = {}): Promise<IosPhone> {
  const connected = await iphones();
  if (!options.udid && connected.length > 1) {
    throw new Error(
      `playwright-touch: ${connected.length} devices are on the cable. Say which one with udid: ${connected.map((one) => one.udid).join(', ')}`,
    );
  }
  const phone = options.udid ? connected.find((one) => one.udid === options.udid) : connected[0];
  if (!phone) {
    throw new Error(
      options.udid
        ? `playwright-touch: no iPhone with the identifier ${options.udid} is on the cable.`
        : 'playwright-touch: no iPhone is on the cable. Connect one and unlock it.',
    );
  }
  const door = await lockdown(phone);
  const closing: (() => void)[] = [() => door.close()];
  const undo = () => closing.reverse().forEach((close) => close());
  try {
    const model = String(await door.value('ProductType'));
    const system = String(await door.value('ProductVersion'));

    // WebDriverAgent listens on the phone itself; its two ports are brought over the cable.
    const commands = await forward(phone, 8100);
    const pictures = await forward(phone, 9100);
    closing.push(commands.close, pictures.close);
    const agent = `http://127.0.0.1:${commands.port}`;
    // The agent is told the name the owner gave the phone only on old systems, so the phone is
    // recognised by the system it runs and not by a name.
    const touch = await webDriverAgent(agent, { name: '', system }, `http://127.0.0.1:${pictures.port}`);
    if (!touch) {
      throw new Error(
        'playwright-touch: WebDriverAgent is not running on the iPhone. Start it with: playwright-touch iphone --wda <folder>',
      );
    }
    const ask = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
      const response = await fetch(agent + path, {
        method,
        signal: AbortSignal.timeout(30_000),
        headers: { 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      return (await response.json()) as {
        sessionId?: string;
        value?: { error?: string; message?: string; bundleId?: string } | null;
      };
    };
    const inSession = async (path: string, body: unknown) => {
      const session = (await ask('GET', '/status')).sessionId;
      if (!session) throw new Error('playwright-touch: WebDriverAgent on the iPhone lost its session.');
      const said = await ask('POST', `/session/${session}${path}`, body);
      if (said.value?.error)
        throw new Error(`playwright-touch: the iPhone refused: ${said.value.message ?? said.value.error}`);
    };
    const safariInFront = async () => (await touch.front?.()) === SAFARI;

    const inspector = await WebInspector.open(
      () => door.service('com.apple.webinspector'),
      'playwright-touch: the Web Inspector of the iPhone does not answer. Switch it on in Settings, Safari, Advanced, and keep the phone unlocked.',
    );
    closing.push(() => void inspector.close());

    // The phone cannot reach a page served by this computer without a network, but it can reach
    // WebDriverAgent on itself. The tab opens on that, and the page is then written into it.
    const startUrl = 'http://127.0.0.1:8100/status';
    let restartedSafari = false;
    const opener: Opener = {
      url: startUrl,
      ownOnly: true,
      inFront: safariInFront,
      async open() {
        // Safari goes back to a tab that already shows an address instead of opening another, so
        // the address is made new each time. Safari is named, or the phone's default browser,
        // which may be another one, would be given the address.
        await inSession('/url', { url: `${startUrl}?${Date.now()}`, bundleId: SAFARI });
      },
      async expect() {
        // With Web Inspector switched off the service still answers; Safari is just not in it.
        for (let waited = 0; waited < 40 && !inspector.knows(SAFARI); waited++) {
          if (waited % 10 === 9) inspector.refresh();
          await sleep(100);
        }
        if (!inspector.knows(SAFARI)) {
          throw new Error(
            'playwright-touch: Safari on the iPhone is not offered for inspection. Switch on Settings, Safari, Advanced, Web Inspector, then close Safari and open it again.',
          );
        }
      },
      async prepare(session) {
        await session.evaluate(
          `(document.open(), document.write('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>playwright-touch</title><body style="margin:0;height:100vh">'), document.close(), addEventListener('touchstart', (e) => { window.__touch = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }, { passive: true }), true)`,
        );
      },
      async revive() {
        if (!options.restartSafari) {
          throw new Error(
            'playwright-touch: Safari on the iPhone opened the tab but does not announce it to the Web Inspector, which happens when Safari was already running. Close Safari on the phone and try again, or pass restartSafari: true to have it closed and opened again (its pages reload).',
          );
        }
        await inSession('/wda/apps/terminate', { bundleId: SAFARI });
        await sleep(1000);
        await inSession('/wda/apps/launch', { bundleId: SAFARI });
        restartedSafari = true;
      },
      close() {},
    };
    const { session, origin } = await openTab(inspector, touch, phone.udid, 'the iPhone', opener);
    // Before every gesture: a finger that misses the page would land on the owner's home screen
    // or in another app.
    const guard = async () => {
      if (!(await safariInFront())) {
        throw new Error(
          'playwright-touch: Safari is not the app in front on the iPhone, so nothing is touched. Bring Safari back to the tab this opened.',
        );
      }
    };
    return {
      model,
      system,
      touch: 'WebDriverAgent',
      restartedSafari,
      page: createPage(session, touch, origin, undefined, guard),
      async close() {
        try {
          // The tab goes back to its start page. A tab there is known to be ours next time, and
          // no address that was visited has to be written down to find it again.
          await session.evaluate(`void (location.href = ${JSON.stringify(startUrl)})`).catch(() => undefined);
          await touch.close();
          session.close();
          await inspector.close();
        } finally {
          commands.close();
          pictures.close();
          door.close();
        }
      },
    };
  } catch (error) {
    undo();
    throw error;
  }
}
