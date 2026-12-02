// How steady is a fling when the computer is busy? Compares this package with the helper people
// usually write by hand: the same touch points, sent as fast as the loop runs, without timestamps.
//   node bench/steady.ts            an emulated phone, idle and with the processor kept busy
//   node bench/steady.ts --android  Chrome on the Android phone on the cable
import { spawn } from 'node:child_process';
import { chromium, type Page } from 'playwright-core';
import { connectAndroid, fling } from '../src/index.ts';

const html =
  '<meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0"><div style="height:40000px;background:linear-gradient(#fff,#99b)"></div>';
const RUNS = 12;

/** The usual hand-written fling: seven touch points 17 ms apart by the loop's own clock. */
async function handWritten(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const point = (y: number) => [{ x: 196, y, id: 0 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(575) });
  for (let i = 1; i <= 7; i++) {
    await new Promise((resolve) => setTimeout(resolve, 17));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(575 - (300 * i) / 7) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

const span = (values: number[]) => `${Math.min(...values)} to ${Math.max(...values)} px`;
const ours = (page: Page) => fling(page, { from: { x: 196, y: 575 }, to: { x: 196, y: 275 }, duration: 120 });

if (process.argv.includes('--android')) {
  const phone = await connectAndroid();
  const page = await phone.newPage();
  const onPhone = async (gesture: (page: Page) => Promise<void>) => {
    const out: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      await page.goto('data:text/html,' + encodeURIComponent(html));
      await page.waitForTimeout(300);
      await gesture(page);
      await page.waitForTimeout(3000);
      out.push(await page.evaluate(() => Math.round(scrollY)));
    }
    return out;
  };
  try {
    const mine = await onPhone(ours);
    const theirs = await onPhone(handWritten);
    console.log(`A 300 px fling on ${phone.model}, ${RUNS} runs each. How far the page ended up:`);
    console.log(`  this package:  ${span(mine)}`);
    console.log(`  hand-written:  ${span(theirs)}`);
  } finally {
    await phone.close();
  }
  process.exit(0);
}

const browser = await chromium.launch({ channel: 'chrome' });
async function distances(gesture: (page: Page) => Promise<void>): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const context = await browser.newContext({
      viewport: { width: 393, height: 851 },
      deviceScaleFactor: 2.75,
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    await page.setContent(html);
    await gesture(page);
    await page.waitForTimeout(2500);
    out.push(await page.evaluate(() => Math.round(scrollY)));
    await context.close();
  }
  return out;
}
const idle = { ours: await distances(ours), hand: await distances(handWritten) };
const burners = Array.from({ length: 10 }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
await new Promise((resolve) => setTimeout(resolve, 500));
let busy: typeof idle;
try {
  busy = { ours: await distances(ours), hand: await distances(handWritten) };
} finally {
  for (const burner of burners) burner.kill();
}
await browser.close();

console.log(`A 300 px fling, ${RUNS} runs each. How far the page ended up:`);
console.log(`  this package, idle computer:  ${span(idle.ours)}`);
console.log(`  this package, busy computer:  ${span(busy.ours)}`);
console.log(`  hand-written, idle computer:  ${span(idle.hand)}`);
console.log(`  hand-written, busy computer:  ${span(busy.hand)}`);
