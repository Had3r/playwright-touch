import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { chromium } from 'playwright-core';
import { ownTabsOnly } from '../src/own-tabs.ts';

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

test('a client behind the relay sees and drives only the tabs it opens', async () => {
  const port = await freePort();
  // Somebody's browser, with a tab of theirs already open.
  const theirs = await chromium.launch({
    channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome',
    args: [`--remote-debugging-port=${port}`],
  });
  const ownerTab = await theirs.newPage();
  await ownerTab.setContent('<title>private</title><p>the owner was reading this</p>');

  const relay = await ownTabsOnly(port);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${relay.port}`);
  const context = browser.contexts()[0]!;
  assert.equal(context.pages().length, 0, 'the tab that was already open is not shown');

  const page = await context.newPage();
  await page.setContent('<meta name="viewport" content="width=device-width"><div style="height:5000px">ours</div>');
  assert.equal(await page.evaluate(() => document.body.innerText.trim()), 'ours');
  assert.equal(context.pages().length, 1);
  await page.close();

  await browser.close();
  relay.close();
  assert.equal(await ownerTab.title(), 'private', 'and it is still open, untouched');
  await theirs.close();
});

test('large messages pass through the relay in both directions', async () => {
  const port = await freePort();
  const theirs = await chromium.launch({
    channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome',
    args: [`--remote-debugging-port=${port}`],
  });
  const relay = await ownTabsOnly(port);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${relay.port}`);
  try {
    const page = await browser.contexts()[0]!.newPage();
    // Past 64 KiB a WebSocket frame carries its length in eight bytes; non-ASCII text checks the byte counting.
    const big = 'zażółć gęślą jaźń '.repeat(20_000);
    const echoed = await page.evaluate((text) => text + '!', big);
    assert.equal(echoed.length, big.length + 1);
    assert.equal(echoed, big + '!');
    await page.close();
  } finally {
    await browser.close();
    relay.close();
    await theirs.close();
  }
});

test('only our tabs are listed or reachable: not tabs from before, not tabs the owner opens later', async () => {
  const port = await freePort();
  const theirs = await chromium.launch({
    channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome',
    args: [`--remote-debugging-port=${port}`],
  });
  const before = await theirs.newPage();
  await before.setContent('<title>before</title>');
  const relay = await ownTabsOnly(port);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${relay.port}`);
  try {
    const context = browser.contexts()[0]!;
    const ours = await context.newPage();
    await ours.setContent('<title>ours</title>');
    const titles = await Promise.all(context.pages().map((page) => page.title()));
    assert.deepEqual(titles, ['ours']);

    // The owner opens another tab while we are connected: it stays theirs.
    const later = await theirs.newPage();
    await later.setContent('<title>later</title>');
    await ours.waitForTimeout(300);
    assert.deepEqual(await Promise.all(context.pages().map((page) => page.title())), ['ours']);

    // Asking the browser directly does not list the owner's tabs either, and they cannot be attached to.
    const raw = await browser.newBrowserCDPSession();
    const listed = (await raw.send('Target.getTargets')).targetInfos.filter((info) => info.type === 'page');
    assert.deepEqual(
      listed.map((info) => info.title),
      ['ours'],
    );
    const hidden = (await (await theirs.newBrowserCDPSession()).send('Target.getTargets')).targetInfos.find(
      (info) => info.title === 'before',
    )!;
    await assert.rejects(
      raw.send('Target.attachToTarget', { targetId: hidden.targetId, flatten: true }),
      /No target with given id/,
    );

    // Asking to be told about every tab does not bring news of the owner's either.
    const heard: string[] = [];
    raw.on('Target.targetCreated', (event) => heard.push(event.targetInfo.title || event.targetInfo.url));
    raw.on('Target.targetInfoChanged', (event) => heard.push(event.targetInfo.title || event.targetInfo.url));
    await raw.send('Target.setDiscoverTargets', { discover: true });
    const another = await theirs.newPage();
    await another.setContent('<title>another</title>');
    await ours.waitForTimeout(400);
    assert.deepEqual(
      heard.filter((name) => /before|later|another/.test(name)),
      [],
      `heard about: ${heard.join(', ')}`,
    );

    // A tab that one of ours opens is ours.
    const [popup] = await Promise.all([
      context.waitForEvent('page'),
      ours.evaluate(() => void window.open('about:blank')),
    ]);
    assert.equal(context.pages().length, 2);
    await popup.close();
  } finally {
    await browser.close();
    relay.close();
    await theirs.close();
  }
});
