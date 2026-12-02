/**
 * The switch for launching Chromium that makes scroll distances exact. Chromium smooths scrolling
 * between touch events by guessing where the finger is at each frame, and on a busy machine the
 * guess costs a swipe 15 px in some runs. With the smoothing off, the page moves by exactly what
 * the events say.
 *
 * Chromium honours only the last `--disable-features` switch it is given, and Playwright passes
 * one of its own with features it needs switched off. So this returns Playwright's list with one
 * more name in it, read from a browser started for a moment. Pass it where the browser is
 * launched: `launchOptions: { args: await steadyScrollArgs() }`. It does not apply to a browser on
 * a phone.
 */
export async function steadyScrollArgs(launch: { channel?: string; executablePath?: string } = {}): Promise<string[]> {
  const { chromium } = await import('playwright-core');
  // The list is Playwright's and the same for every browser it starts, so any one that is there
  // will do: the one asked for, or else the one Playwright downloaded, or else Chrome itself.
  const candidates =
    launch.channel || launch.executablePath ? [launch] : [{}, { channel: 'chrome' }, { channel: 'msedge' }];
  let server: Awaited<ReturnType<typeof chromium.launchServer>> | undefined;
  for (const candidate of candidates) {
    server = await chromium.launchServer(candidate).catch(() => undefined);
    if (server) break;
  }
  if (!server)
    throw new Error(
      'playwright-touch: no Chromium-based browser could be started to read the switches from. Run "npx playwright install chromium", or install Chrome.',
    );
  try {
    const theirs = server
      .process()
      .spawnargs.find((argument) => argument.startsWith('--disable-features='))
      ?.slice('--disable-features='.length);
    const features = new Set((theirs ?? '').split(',').filter(Boolean));
    features.add('ResamplingScrollEvents');
    return [`--disable-features=${[...features].join(',')}`];
  } finally {
    await server.close();
  }
}
