import { execFile } from 'node:child_process';
import { ownTabsOnly } from './own-tabs.ts';
import { realPhones } from './chromium/gestures.ts';
import type { Browser, BrowserContext, Page } from 'playwright-core';

/** Chrome on an Android phone, joined through `connectAndroid()`. */
export interface AndroidPhone {
  /** Model name the phone reports, for logs. */
  model: string;
  browser: Browser;
  /** Chrome's own context on the phone. The tabs that were already open are not in it. */
  context: BrowserContext;
  /** Opens a tab of our own. The tabs already open on the phone are left alone. */
  newPage(): Promise<Page>;
  /** Closes the tabs opened through `newPage`, disconnects and removes the port forward. Chrome stays open. */
  close(): Promise<void>;
}

const CHROME = 'com.android.chrome';

function adb(args: string[], serial?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('adb', serial ? ['-s', serial, ...args] : args, { timeout: 15_000 }, (error, stdout, stderr) => {
      if (error && (error as NodeJS.ErrnoException).code === 'ENOENT')
        reject(
          new Error(
            'playwright-touch: adb was not found. Install Android platform tools and make sure adb is on the PATH.',
          ),
        );
      else if (error)
        reject(new Error(`playwright-touch: adb ${args.join(' ')} failed: ${(stderr || error.message).trim()}`));
      else resolve(stdout);
    });
  });
}

/**
 * What the screen is doing, read from `dumpsys power` and `dumpsys window`: a page is only drawn,
 * and so can only be touched, on a screen that is on and past the lock screen.
 */
export function phoneState(power: string, window: string): 'ready' | 'screen off' | 'locked' {
  const wakefulness = /mWakefulness=(\w+)/.exec(power)?.[1];
  if (wakefulness && wakefulness !== 'Awake') return 'screen off';
  const focus = /mCurrentFocus=.*$/m.exec(window)?.[0] ?? '';
  if (/mDreamingLockscreen=true/.test(window) || /Keyguard|NotificationShade|Bouncer/i.test(focus)) return 'locked';
  return 'ready';
}

/**
 * Joins Chrome on an Android phone connected over USB (or any device `adb devices` lists) and
 * returns it as a Playwright browser. Needs USB debugging switched on and the computer trusted;
 * nothing has to be changed in Chrome.
 */
export async function connectAndroid(options: { serial?: string } = {}): Promise<AndroidPhone> {
  const listed = (await adb(['devices']))
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 2);
  const wanted = options.serial ? listed.filter(([serial]) => serial === options.serial) : listed;
  if (!options.serial && wanted.length > 1)
    throw new Error(
      `playwright-touch: ${wanted.length} Android devices are connected. Say which one with the serial option: ${wanted.map(([serial]) => serial).join(', ')}.`,
    );
  if (wanted.length === 0)
    throw new Error(
      'playwright-touch: no Android phone found. Connect it with a cable and switch on USB debugging in the developer options.',
    );
  const [serial, status] = wanted[0]!;
  if (status === 'unauthorized')
    throw new Error(
      'playwright-touch: the phone has not trusted this computer yet. Unlock it and accept the "Allow USB debugging?" prompt.',
    );
  if (status !== 'device')
    throw new Error(`playwright-touch: the phone is ${status}. Reconnect the cable and try again.`);

  const state = phoneState(
    await adb(['shell', 'dumpsys', 'power'], serial),
    await adb(['shell', 'dumpsys', 'window'], serial),
  );
  if (state !== 'ready')
    throw new Error(
      `playwright-touch: the phone is ${state === 'locked' ? 'locked' : 'asleep'}. Unlock it and keep the screen on: a page is not drawn behind the lock screen, so it cannot be touched.`,
    );

  if (!(await adb(['shell', 'pm', 'list', 'packages', CHROME], serial)).includes(CHROME))
    throw new Error('playwright-touch: Chrome is not installed on the phone.');
  // Brings Chrome to the front (starting it if needed) so its pages are drawn.
  await adb(['shell', 'monkey', '-p', CHROME, '-c', 'android.intent.category.LAUNCHER', '1'], serial);
  await new Promise((resolve) => setTimeout(resolve, 1200));

  const port = Number((await adb(['forward', 'tcp:0', 'localabstract:chrome_devtools_remote'], serial)).trim());
  if (!port) throw new Error('playwright-touch: could not forward a port to Chrome on the phone.');
  const unforward = () => adb(['forward', '--remove', `tcp:${port}`], serial).catch(() => undefined);

  let chromium: typeof import('playwright-core').chromium;
  try {
    ({ chromium } = await import('playwright-core'));
  } catch {
    await unforward();
    throw new Error(
      'playwright-touch: Playwright is not installed here. Add playwright, @playwright/test or playwright-core to the project.',
    );
  }
  // A Chrome that was just started takes a moment to open its debugging socket, so ask until it answers.
  // The connection goes through a relay that hides the tabs already open on the phone.
  let browser: Browser | undefined;
  let relay: Awaited<ReturnType<typeof ownTabsOnly>> | undefined;
  let reason = '';
  for (const deadline = Date.now() + 20_000; !browser && Date.now() < deadline;) {
    try {
      relay = await ownTabsOnly(port);
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${relay.port}`, { timeout: 15_000 });
    } catch (error) {
      relay?.close();
      reason = (error as Error).message.split('\n')[0] ?? '';
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  if (!browser) {
    await unforward();
    throw new Error(
      `playwright-touch: Chrome on the phone did not answer (${reason}). Open Chrome on the phone once, then try again.`,
    );
  }
  const context = browser.contexts()[0]!;
  realPhones.add(context);
  // The name is only for logs, so a phone that will not tell it is no reason to give up.
  const model = (await adb(['shell', 'getprop', 'ro.product.model'], serial).catch(() => 'Android phone')).trim();
  const ours: Page[] = [];
  return {
    model,
    browser,
    context,
    async newPage() {
      const page = await context.newPage();
      ours.push(page);
      return page;
    },
    async close() {
      for (const page of ours) await page.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
      relay?.close();
      await unforward();
    },
  };
}
