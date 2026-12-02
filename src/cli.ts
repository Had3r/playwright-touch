#!/usr/bin/env node
// The phone from the desk, as commands:
//   playwright-touch report <url> [--tap <selector>] [--fingers] [--iphone] [--out <file>] [--json <file>]
//   playwright-touch fits <url> [<url> ...] [--targets]
//   playwright-touch simulator --wda <folder> [--udid <udid>]
//   playwright-touch iphone --wda <folder> [--team <team>] [--udid <udid>]
import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { anotherDevice, boot, describe, servedBy, simulators } from './ios/device.ts';
import { iphones } from './ios/usbmux.ts';
import {
  coldLoad,
  connectAndroid,
  connectIphone,
  connectSimulator,
  film,
  findOverflow,
  findSmallTargets,
  fling,
  showTouches,
  steadyScrollArgs,
  tap,
  watchVitals,
  writeComparison,
  type Run,
  type SharedPage,
} from './index.ts';

const HELP = `playwright-touch: the phone from the desk

  playwright-touch report <url> [--tap <selector>] [--fingers] [--iphone] [--out <file>] [--json <file>]
      Visits the address cold on every device at hand, flings the page, taps the selector if one
      is given, and writes one report with a column per device (default report.html).
      Devices: an emulated phone in Chrome, the Android phone on the cable, a booted iPhone simulator.
      With --fingers the film strips show a dot where each finger was.
      With --iphone the iPhone on the cable is visited too. It is only touched when asked for,
      because it is somebody's own phone: Safari on it may be closed and opened again, and the
      film strips show its whole screen, a notification that arrives included.
      With --json the numbers are also written as JSON, for scripts.

  playwright-touch fits <url> [<url> ...] [--targets]
      Opens each address cold at 320, 360 and 393 px in an emulated phone, flings it three times
      and names whatever makes the page wider than the screen. Exits with 1 if anything does, and with 2 if a page
      could not be opened. It also counts the links and buttons too small for a finger (under 24 px
      without room around them, as in WCAG 2.2); with --targets those fail the check as well.

  playwright-touch steady-args
      Prints the browser switch that makes scroll distances exact, for the Playwright installed
      here. Paste it into launchOptions.args.

  playwright-touch simulator --wda <folder> [--udid <udid>]
      Gets an iPhone simulator ready for report and for connectSimulator(): boots it without
      opening its window, builds WebDriverAgent from the given checkout if it is not built yet,
      and keeps it running until Ctrl-C. Without --udid it takes the booted iPhone, or the newest
      one there is.

  playwright-touch iphone --wda <folder> [--team <team>] [--udid <udid>]
      Gets the iPhone on the cable ready for connectIphone() and for report --iphone: builds
      WebDriverAgent from the given checkout, signs it for the phone and keeps it running until
      Ctrl-C. Xcode needs an Apple Account; without --team the team of the Apple Development
      certificate in the keychain is used.
`;

async function emulatedBrowser() {
  let playwright: typeof import('playwright-core');
  try {
    playwright = await import('playwright-core');
  } catch {
    throw new Error(
      'playwright-touch: Playwright is not installed here. Add playwright, @playwright/test or playwright-core to the project.',
    );
  }
  // The Chrome that is installed, or the Chromium that Playwright downloaded.
  return playwright.chromium.launch({ channel: 'chrome' }).catch(() => playwright.chromium.launch());
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function report(
  url: string,
  options: { tap?: string; out: string; json?: string; fingers?: boolean; iphone?: boolean },
): Promise<number> {
  const visit = async (device: string, page: SharedPage): Promise<Run> => {
    if (options.fingers) await showTouches(page);
    await coldLoad(page, url);
    const vitals = await watchVitals(page);
    const flung = await film(page, () => fling(page, { direction: 'up' }), { settle: 2500 });
    if (options.tap) {
      await tap(page.locator(options.tap));
      await pause(1200);
    }
    const after = await vitals.read();
    console.log(
      `${device}: first paint ${after.fcp ?? '?'} ms, largest paint ${after.lcp ?? '?'} ms, slowest interaction ${after.inp === null ? 'none seen' : after.inp + ' ms'}`,
    );
    return { device, vitals: after, films: [{ label: 'A hard fling', film: flung }] };
  };
  const runs: Run[] = [];
  const attempt = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      console.log(`${name} skipped: ${(error as Error).message.replace(/^playwright-touch: /, '').split('\n')[0]}`);
    }
  };

  await attempt('Emulated phone', async () => {
    const browser = await emulatedBrowser();
    try {
      const context = await browser.newContext({
        viewport: { width: 393, height: 851 },
        deviceScaleFactor: 2.75,
        isMobile: true,
        hasTouch: true,
      });
      runs.push(await visit('Chrome, emulated phone on this computer', await context.newPage()));
    } finally {
      await browser.close();
    }
  });
  await attempt('Android phone', async () => {
    const phone = await connectAndroid();
    try {
      runs.push(await visit(`Chrome ${phone.browser.version().split('.')[0]}, ${phone.model}`, await phone.newPage()));
    } finally {
      await phone.close();
    }
  });
  await attempt('iPhone simulator', async () => {
    const simulator = await connectSimulator();
    try {
      runs.push(await visit(`Safari, ${simulator.model} simulator`, simulator.page));
    } finally {
      await simulator.close();
    }
  });

  if (options.iphone) {
    await attempt('iPhone', async () => {
      // Asking for the phone's column is also the say-so for starting Safari again when it has to be.
      const phone = await connectIphone({ restartSafari: true });
      try {
        if (phone.restartedSafari) console.log('Safari on the iPhone was closed and opened again to get a tab.');
        runs.push(await visit(`Safari, ${phone.model} on the cable with iOS ${phone.system}`, phone.page));
      } finally {
        await phone.close();
      }
    });
  }

  if (runs.length === 0) {
    console.error('Nothing could be measured.');
    return 1;
  }
  writeComparison(options.out, { title: 'One visit, side by side', url, runs, framesPerFilm: 6 });
  console.log(`${options.out} written with ${runs.length} device${runs.length === 1 ? '' : 's'}`);
  if (options.json) {
    // The numbers alone, for a script that wants to compare them with a budget or with last week.
    const devices = runs.map((run) => ({
      device: run.device,
      vitals: run.vitals,
      films: (run.films ?? []).map(({ label, film: shot }) => ({
        label,
        frames: shot.frames.length,
        duration: shot.duration,
        scrolledFor: shot.scrolledFor,
        longestPause: shot.longestPause,
      })),
    }));
    writeFileSync(options.json, JSON.stringify({ url, measuredAt: new Date().toISOString(), devices }, null, 2) + '\n');
    console.log(`${options.json} written`);
  }
  return 0;
}

async function fits(urls: string[], options: { targets?: boolean } = {}): Promise<number> {
  const browser = await emulatedBrowser();
  let failures = 0;
  let broken = false;
  try {
    for (const url of urls) {
      for (const width of [320, 360, 393]) {
        const context = await browser.newContext({
          viewport: { width, height: 700 },
          deviceScaleFactor: 2,
          isMobile: true,
          hasTouch: true,
        });
        const page = await context.newPage();
        try {
          await coldLoad(page, url, { settle: 1200 });
        } catch (error) {
          console.log(`${url} at ${width} px: could not be opened: ${(error as Error).message.split('\n')[0]}`);
          broken = true;
          await context.close();
          break;
        }
        const vitals = await watchVitals(page);
        const wide = await findOverflow(page);
        for (let i = 0; i < 3; i++) {
          await fling(page, { direction: 'up' });
          await pause(900);
        }
        for (const late of await findOverflow(page))
          if (!wide.some((early) => early.element === late.element)) wide.push(late);
        const end = await vitals.read();
        // Counted once the page has been flung through, so that what loads late is there too.
        const small = await findSmallTargets(page);
        if (wide.length || (options.targets && small.length)) failures++;
        const verdict =
          wide.length === 0 ? 'fits' : `too wide: ${wide.map((one) => `${one.element} by ${one.by} px`).join(', ')}`;
        // Load times are left out on purpose: the first visit pays for the connection, which would read as a slow width.
        const named = small
          .slice(0, 3)
          .map((one) => `${one.element} ${one.width}x${one.height}`)
          .join(', ');
        const targets = small.length === 0 ? 'none' : `${small.length} (${named}${small.length > 3 ? ', ...' : ''})`;
        console.log(
          `${url} at ${width} px: ${verdict} | targets too small for a finger: ${targets} | layout shift after three flings ${end.cls ?? '?'}`,
        );
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
  // 1: something is too wide. 2: a page could not be opened, so nothing is known about it.
  return broken ? 2 : failures ? 1 : 0;
}

const sh = (command: string, args: string[]) =>
  new Promise<string>((done, fail) => {
    execFile(command, args, { maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) =>
      error
        ? fail(new Error(`${command} ${args[0]} failed: ${(stderr || error.message).trim().split('\n').pop()}`))
        : done(stdout),
    );
  });

const WDA = 'http://127.0.0.1:8100';

async function simulator(options: { wda?: string; udid?: string }): Promise<number> {
  if (!options.wda)
    throw new Error(
      'Say where WebDriverAgent is: --wda <folder>. Get it with: git clone --depth 1 https://github.com/appium/WebDriverAgent.git',
    );
  const folder = resolve(options.wda);
  if (!existsSync(join(folder, 'WebDriverAgent.xcodeproj')))
    throw new Error(`${folder} is not a WebDriverAgent checkout: there is no WebDriverAgent.xcodeproj in it.`);

  const iphones = (await simulators()).filter((one) => one.name.startsWith('iPhone'));
  // Without a choice, the one that is running, or else the one with the newest system.
  const device = options.udid
    ? iphones.find((one) => one.udid === options.udid)
    : (iphones.find((one) => one.state === 'Booted') ?? iphones.at(-1));
  if (!device) {
    throw new Error(
      options.udid
        ? `No iPhone simulator with the identifier ${options.udid}.`
        : 'No iPhone simulator is installed. Add one in Xcode.',
    );
  }
  // Asked before anything is booted, so that a refusal leaves the machine as it was.
  const served = await servedBy(WDA);
  const other = served && anotherDevice(served, device);
  if (other) {
    throw new Error(
      `WebDriverAgent already answers on port 8100, but for ${other}, not for ${describe(device)}. Stop that one first.`,
    );
  }
  if (device.state !== 'Booted') console.log(`Booting ${device.name}...`);
  await boot(device);
  if (served) {
    console.log(`WebDriverAgent already answers on port 8100. ${device.name} is ready.`);
    return 0;
  }
  const answering = async () => (await servedBy(WDA)) !== null;
  const destination = `platform=iOS Simulator,id=${device.udid}`;
  const products = join(folder, 'build', 'Build', 'Products');
  const testRun = () =>
    existsSync(products)
      ? readdirSync(products).find((file) => file.endsWith('.xctestrun') && file.includes('iphonesimulator'))
      : undefined;
  if (!testRun()) {
    console.log('Building WebDriverAgent, which takes a few minutes the first time...');
    await sh('xcodebuild', [
      'build-for-testing',
      '-project',
      join(folder, 'WebDriverAgent.xcodeproj'),
      '-scheme',
      'WebDriverAgentRunner',
      '-destination',
      destination,
      '-derivedDataPath',
      join(folder, 'build'),
      'CODE_SIGNING_ALLOWED=NO',
    ]);
  }
  const runner = spawn(
    'xcodebuild',
    ['test-without-building', '-xctestrun', join(products, testRun()!), '-destination', destination],
    { stdio: 'ignore' },
  );
  const gone = new Promise<number>((done) => runner.once('exit', (exit) => done(exit ?? 1)));
  // Ctrl-C is the normal way to stop this, also before WebDriverAgent has come up.
  let stopped = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      stopped = true;
      runner.kill();
    });
  let ended = false;
  void gone.then(() => (ended = true));
  // A child stopped by a signal has no exit code, so the exit itself is what ends the wait.
  for (let waited = 0; waited < 120 && !ended; waited++) {
    if (await answering()) {
      console.log(`${device.name} is ready, with WebDriverAgent on port 8100. Leave this running; Ctrl-C stops it.`);
      // Stopped by Ctrl-C is the normal way out; WebDriverAgent ending by itself is not.
      await gone;
      if (!stopped) console.error('WebDriverAgent stopped by itself.');
      return stopped ? 0 : 1;
    }
    await pause(1000);
  }
  runner.kill();
  if (stopped) return 0;
  throw new Error('WebDriverAgent did not start. Run the xcodebuild commands from the README by hand to see why.');
}

/** The teams of the Apple Development certificates in the keychain, which is what Xcode signs with. */
async function signingTeams(): Promise<string[]> {
  try {
    const certificates = await sh('security', ['find-certificate', '-a', '-c', 'Apple Development', '-p']);
    const teams = new Set<string>();
    for (const certificate of certificates.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ??
      []) {
      const subject = await new Promise<string>((done) => {
        const openssl = execFile('openssl', ['x509', '-noout', '-subject', '-checkend', '0'], (_error, stdout) =>
          done(stdout),
        );
        openssl.stdin?.end(certificate);
      });
      // A certificate that has run out is of no use for signing.
      if (/will expire/.test(subject)) continue;
      const team = /OU\s*=\s*([A-Z0-9]{10})/.exec(subject)?.[1];
      if (team) teams.add(team);
    }
    return [...teams];
  } catch {
    return [];
  }
}

async function iphone(options: { wda?: string; team?: string; udid?: string }): Promise<number> {
  if (!options.wda)
    throw new Error(
      'Say where WebDriverAgent is: --wda <folder>. Get it with: git clone --depth 1 https://github.com/appium/WebDriverAgent.git',
    );
  const folder = resolve(options.wda);
  if (!existsSync(join(folder, 'WebDriverAgent.xcodeproj')))
    throw new Error(`${folder} is not a WebDriverAgent checkout: there is no WebDriverAgent.xcodeproj in it.`);
  const connected = await iphones();
  if (!options.udid && connected.length > 1)
    throw new Error(
      `${connected.length} devices are on the cable. Say which one with --udid: ${connected.map((one) => one.udid).join(', ')}`,
    );
  const phone = options.udid ? connected.find((one) => one.udid === options.udid) : connected[0];
  if (!phone)
    throw new Error(
      options.udid
        ? `No iPhone with the identifier ${options.udid} is on the cable.`
        : 'No iPhone is on the cable. Connect one and unlock it.',
    );
  if (options.team && !/^[A-Z0-9]{10}$/.test(options.team))
    throw new Error('--team takes the ten letters and digits of an Apple developer team, as in ABCDE12345.');
  const teams = options.team ? [options.team] : await signingTeams();
  if (teams.length === 0)
    throw new Error(
      'No signing team. Add an Apple Account in Xcode (Settings, Apple Accounts), create an Apple Development certificate there, and try again or pass --team.',
    );
  // Signing registers the phone with the team, so with several teams the choice is not made here.
  if (teams.length > 1)
    throw new Error(
      `The keychain has Apple Development certificates of ${teams.length} teams: ${teams.join(', ')}. Say which one with --team.`,
    );
  const team = teams[0]!;
  console.log(`Signing with team ${team}. The phone is registered with that team if it is not yet.`);

  console.log('Building WebDriverAgent for the iPhone and starting it, which takes a few minutes the first time...');
  const runner = spawn(
    'xcodebuild',
    [
      'test',
      '-project',
      join(folder, 'WebDriverAgent.xcodeproj'),
      '-scheme',
      'WebDriverAgentRunner',
      '-destination',
      `id=${phone.udid}`,
      '-derivedDataPath',
      join(folder, 'build-iphone'),
      '-allowProvisioningUpdates',
      `DEVELOPMENT_TEAM=${team}`,
      'CODE_SIGN_STYLE=Automatic',
      `PRODUCT_BUNDLE_IDENTIFIER=dev.playwright-touch.wda.${team.toLowerCase()}`,
    ],
    {
      // WebDriverAgent listens on every network the phone is on unless told otherwise. On the
      // phone's own loopback address it is reached over the cable and by nothing on its Wi-Fi.
      env: { ...process.env, TEST_RUNNER_USE_IP: '127.0.0.1' },
    },
  );
  let stopped = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      stopped = true;
      runner.kill();
    });
  // xcodebuild says what went wrong among thousands of lines; the ones that matter are picked out.
  let why = '';
  const examine = (line: string) => {
    if (line.includes('ServerURLHere'))
      console.log('The iPhone is ready, with WebDriverAgent running on it. Leave this running; Ctrl-C stops it.');
    else if (/not been explicitly trusted|Developer App Certificate is not trusted/.test(line))
      why =
        'The iPhone does not trust the developer yet. On the phone open Settings, General, VPN & Device Management, choose the developer app entry and trust it. Then run this again.';
    else if (/errSecInternalComponent/.test(line))
      why =
        'macOS did not let codesign use the signing key. Answer the keychain question with Always Allow, or unlock the login keychain, and run this again.';
    else if (/device is locked|Unlock .* to Continue/i.test(line))
      why = 'The iPhone is locked. Unlock it and run this again.';
    else if (/Developer Mode disabled/i.test(line))
      why = 'Developer Mode is off on the iPhone. Switch it on in Settings, Privacy & Security, and run this again.';
    else if (!why && /error: /.test(line)) why = line.slice(line.indexOf('error: ') + 7).trim();
  };
  // Each stream keeps its own unfinished line, or half a line of one would be glued to the other.
  const lines = () => {
    let pending = '';
    return {
      read(chunk: Buffer) {
        const parts = (pending + chunk.toString('utf8')).split('\n');
        pending = parts.pop() ?? '';
        parts.forEach(examine);
      },
      flush: () => examine(pending),
    };
  };
  const [out, err] = [lines(), lines()];
  runner.stdout.on('data', out.read);
  runner.stderr.on('data', err.read);
  // 'close' comes after the last output has been read, which is where xcodebuild says why it failed.
  const exit = await new Promise<number>((done, fail) => {
    runner.once('error', () => fail(new Error('xcodebuild was not found. Install Xcode and its command line tools.')));
    runner.once('close', (status) => done(status ?? 1));
  });
  out.flush();
  err.flush();
  if (stopped) return 0;
  throw new Error(
    why || `xcodebuild ended with ${exit}. Run the xcodebuild command from the README by hand to see why.`,
  );
}

let code = 0;
try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      tap: { type: 'string' },
      out: { type: 'string', default: 'report.html' },
      json: { type: 'string' },
      fingers: { type: 'boolean' },
      iphone: { type: 'boolean' },
      team: { type: 'string' },
      targets: { type: 'boolean' },
      wda: { type: 'string' },
      udid: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, ...rest] = positionals;
  if (values.help || !command) console.log(HELP);
  else if (command === 'report' && rest[0])
    code = await report(rest[0], {
      tap: values.tap,
      out: values.out,
      json: values.json,
      fingers: values.fingers,
      iphone: values.iphone,
    });
  else if (command === 'fits' && rest.length) code = await fits(rest, { targets: values.targets });
  else if (command === 'simulator') code = await simulator({ wda: values.wda, udid: values.udid });
  else if (command === 'iphone') code = await iphone({ wda: values.wda, team: values.team, udid: values.udid });
  else if (command === 'steady-args') console.log((await steadyScrollArgs()).join(' '));
  else {
    console.error(HELP);
    code = 2;
  }
} catch (error) {
  // Something went wrong before there was a verdict, a mistyped option included. That is 2 for
  // every command, so that 1 always means the command ran and the answer was no.
  console.error((error as Error).message);
  code = 2;
}
process.exit(code);
