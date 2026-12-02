// How often does a gesture come out differently? Each one is repeated many times on a fresh page,
// idle and with the processor kept busy, and the spread of what the page saw is printed.
//   node bench/stress.ts [runs] [part of a gesture's name] [idle|busy]
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chromium, type Page } from 'playwright-core';
import { drag, fling, longPress, pinch, swipe, tap } from '../src/index.ts';

const RUNS = Number(process.argv[2] ?? 100);
const list = readFileSync(new URL('../demo/page.html', import.meta.url), 'utf8');
const playground = readFileSync(new URL('../demo/playground.html', import.meta.url), 'utf8');
// CHROME_ARGS passes extra switches to the browser, for experiments.
const browser = await chromium.launch({
  channel: 'chrome',
  args: (process.env.CHROME_ARGS ?? '').split(' ').filter(Boolean),
});

type Case = { name: string; html: string; run(page: Page): Promise<number>; unit: string };
const cases: Case[] = [
  {
    name: 'swipe 300 px',
    html: list,
    unit: 'px scrolled',
    run: async (page) => {
      await swipe(page, { direction: 'up', distance: 300 });
      await page.waitForTimeout(400);
      return page.evaluate(() => Math.round(scrollY));
    },
  },
  {
    name: 'fling 300 px',
    html: list,
    unit: 'px scrolled',
    run: async (page) => {
      await fling(page, { direction: 'up', distance: 300 });
      await page.waitForTimeout(2200);
      return page.evaluate(() => Math.round(scrollY));
    },
  },
  {
    name: 'tap',
    html: '<meta name="viewport" content="width=device-width, initial-scale=1"><button id="b" style="width:200px;height:80px;margin:40px" onclick="window.n=(window.n||0)+1">b</button>',
    unit: 'clicks',
    run: async (page) => {
      await tap(page.locator('#b'));
      await page.waitForTimeout(150);
      return page.evaluate(() => (window as unknown as { n?: number }).n ?? 0);
    },
  },
  {
    name: 'long press 700 ms',
    html: playground,
    unit: 'ms held',
    run: async (page) => {
      await longPress(page.locator('#press'));
      await page.waitForTimeout(100);
      return page.evaluate(() => (window as unknown as { __state: { held: number } }).__state.held);
    },
  },
  {
    name: 'drag with hold',
    html: playground,
    unit: 'px from the slot',
    run: async (page) => {
      await drag(page.locator('#card'), page.locator('#slot'), { hold: 400 });
      await page.waitForTimeout(150);
      return page.evaluate(() => {
        const c = document.getElementById('card')!.getBoundingClientRect(),
          s = document.getElementById('slot')!.getBoundingClientRect();
        return Math.round(Math.hypot(c.left - s.left, c.top - s.top));
      });
    },
  },
  {
    name: 'pinch element x2',
    html: playground,
    unit: '% of the gap asked for',
    run: async (page) => {
      await pinch(page.locator('#map'), { scale: 2 });
      await page.waitForTimeout(100);
      return page.evaluate(() => {
        const s = (window as unknown as { __state: { gapStart: number; gapEnd: number } }).__state;
        return Math.round((s.gapEnd / s.gapStart / 2) * 100);
      });
    },
  },
  {
    name: 'carousel swipe 200 px',
    html: playground,
    unit: 'px scrolled',
    run: async (page) => {
      await swipe(page.locator('#carousel'), { direction: 'left', distance: 200 });
      await page.waitForTimeout(400);
      return page.evaluate(() => Math.round(document.getElementById('carousel')!.scrollLeft));
    },
  },
];

const only = process.argv[3];
const when = process.argv[4];

async function round(label: string) {
  console.log(`\n${label}, ${RUNS} runs each`);
  for (const test of cases.filter((one) => !only || one.name.includes(only))) {
    const seen = new Map<number, number>();
    let failed = 0;
    for (let i = 0; i < RUNS; i++) {
      const context = await browser.newContext({
        viewport: { width: 393, height: 851 },
        deviceScaleFactor: 2.75,
        isMobile: true,
        hasTouch: true,
      });
      const page = await context.newPage();
      try {
        await page.setContent(test.html);
        const value = await test.run(page);
        seen.set(value, (seen.get(value) ?? 0) + 1);
      } catch {
        failed++;
      }
      await context.close();
    }
    const values = [...seen.keys()].sort((a, b) => a - b);
    const [most, times] = [...seen.entries()].sort((a, b) => b[1] - a[1])[0] ?? [NaN, 0];
    const odd = values
      .filter((value) => Math.abs(value - most) > Math.max(3, Math.abs(most) * 0.05))
      .map((value) => `${value} (${seen.get(value)}x)`);
    console.log(
      `  ${test.name.padEnd(22)} ${String(values[0])} to ${String(values.at(-1))} ${test.unit}, most often ${most} (${times}x)${failed ? `, ${failed} threw` : ''}${odd.length ? ` | more than 5% off: ${odd.join(', ')}` : ''}`,
    );
  }
}

if (when !== 'busy') await round('Idle computer');
if (when === 'idle') {
  await browser.close();
  process.exit(0);
}
const burners = Array.from({ length: 10 }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
await new Promise((resolve) => setTimeout(resolve, 500));
try {
  await round('Ten busy processes');
} finally {
  for (const burner of burners) burner.kill();
}
await browser.close();
