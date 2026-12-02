// Safari in an iPhone simulator: pages are read through the Web Inspector and touched through the
// simulator's own input, so the page gets real touches, scrolling and momentum.
import { boot, simulators } from './device.ts';
import { WebInspector } from './inspector.ts';
import { createPage, type IosPage } from './page.ts';
import { openTab, remember } from './tab.ts';
import { run, simctl } from './tools.ts';
import { idbTouch, webDriverAgent } from './touch.ts';

export type { IosLocator, IosPage } from './page.ts';

/** Safari in an iPhone simulator, joined through `connectSimulator()`. */
export interface IosSimulator {
  /** The simulated model, for logs. */
  model: string;
  /** What puts the fingers on the screen. */
  touch: 'WebDriverAgent' | 'idb';
  page: IosPage;
  /** Disconnects. Safari and the simulator keep running. */
  close(): Promise<void>;
}

/**
 * Joins Safari in a booted iPhone simulator. With `udid`, that simulator is booted first if it is
 * not running (without opening the Simulator window). Needs Xcode.
 *
 * Fingers go through WebDriverAgent when one is running for the simulator (at `wda`, by default
 * http://127.0.0.1:8100): every gesture works and follows its path exactly. Without it they go
 * through `idb`, which has to be on the PATH: one finger, straight lines.
 */
export async function connectSimulator(options: { udid?: string; wda?: string } = {}): Promise<IosSimulator> {
  const all = await simulators();
  const device = options.udid
    ? all.find((one) => one.udid === options.udid)
    : all.find((one) => one.state === 'Booted' && one.name.startsWith('iPhone'));
  if (!device && options.udid) {
    throw new Error(
      `playwright-touch: no simulator with the identifier ${options.udid}. List them with: xcrun simctl list devices`,
    );
  }
  if (!device) {
    throw new Error(
      'playwright-touch: no iPhone simulator is running. Boot one with: xcrun simctl boot "iPhone 17", or pass its udid.',
    );
  }
  const udid = device.udid;
  await boot(device);
  const idb = async (...args: string[]) => {
    try {
      return await run(
        'idb',
        [...args, '--udid', udid],
        'idb was not found. Touch in the simulator goes through it; install it from https://fbidb.io.',
      );
    } catch (error) {
      // idb keeps a helper per simulator, and the helper does not survive the simulator being restarted.
      if (/Mach port invalid|connect to companion/.test((error as Error).message))
        throw new Error(
          'playwright-touch: idb lost the simulator, which happens when the simulator was restarted. Run "idb kill" and try again.',
        );
      throw error;
    }
  };
  const touch = (await webDriverAgent(options.wda ?? 'http://127.0.0.1:8100', device)) ?? idbTouch(idb, udid);
  if (touch.name === 'idb') await idb('describe');

  const socketPath = (await simctl('getenv', udid, 'RWI_LISTEN_SOCKET')).trim();
  if (!socketPath) throw new Error('playwright-touch: the simulator does not offer a Web Inspector socket.');
  const inspector = await WebInspector.open(socketPath);
  let tab;
  try {
    tab = await openTab(inspector, touch, udid, device.name);
  } catch (error) {
    await inspector.close();
    await touch.close();
    throw error;
  }
  const { session, origin } = tab;

  return {
    model: device.name,
    touch: touch.name,
    page: createPage(session, touch, origin, () => remember(session, udid)),
    async close() {
      await remember(session, udid);
      await touch.close();
      session.close();
      await inspector.close();
    },
  };
}
