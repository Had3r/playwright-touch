// The same question as bench/stress.ts, for Safari in a booted iPhone simulator: how often does a
// gesture come out differently?
//   node bench/stress-safari.ts [runs] [part of a gesture's name]
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { connectSimulator, type IosPage } from '../src/index.ts';

const RUNS = Number(process.argv[2] ?? 30);
const pages: Record<string, string> = {
  '/list': readFileSync(new URL('../demo/page.html', import.meta.url), 'utf8'),
  '/play': readFileSync(new URL('../demo/playground.html', import.meta.url), 'utf8'),
  '/tap':
    '<meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0"><button id="b" style="width:200px;height:80px;margin:40px" onclick="window.count=(window.count||0)+1">b</button>',
};
const server = createServer((request, response) =>
  response.writeHead(200, { 'content-type': 'text/html' }).end(pages[request.url!.split('?')[0]!] ?? ''),
);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Case = { name: string; path: string; unit: string; needs?: 'WebDriverAgent'; run(page: IosPage): Promise<number> };
const cases: Case[] = [
  {
    name: 'swipe 300 px',
    path: '/list',
    unit: 'px scrolled',
    run: async (page) => {
      await page.swipe({ direction: 'up', distance: 300 });
      await pause(900);
      return page.evaluate<number>('Math.round(scrollY)');
    },
  },
  {
    name: 'fling 300 px',
    path: '/list',
    unit: 'px scrolled',
    run: async (page) => {
      await page.fling({ direction: 'up', distance: 300 });
      await pause(3000);
      return page.evaluate<number>('Math.round(scrollY)');
    },
  },
  {
    name: 'tap',
    path: '/tap',
    unit: 'clicks',
    run: async (page) => {
      await page.tap('#b');
      await pause(400);
      return page.evaluate<number>('window.count || 0');
    },
  },
  {
    name: 'long press 700 ms',
    path: '/play',
    unit: 'ms held',
    run: async (page) => {
      await page.longPress('#press');
      await pause(200);
      return page.evaluate<number>('__state.held');
    },
  },
  {
    name: 'drag with hold',
    path: '/play',
    unit: 'px from the slot',
    needs: 'WebDriverAgent',
    run: async (page) => {
      await page.drag('#card', '#slot', { hold: 450 });
      await pause(300);
      return page.evaluate<number>(
        `(() => { const c = document.getElementById('card').getBoundingClientRect(), s = document.getElementById('slot').getBoundingClientRect(); return Math.round(Math.hypot(c.left - s.left, c.top - s.top)); })()`,
      );
    },
  },
  {
    name: 'pinch element x2',
    path: '/play',
    unit: '% of the gap asked for',
    needs: 'WebDriverAgent',
    run: async (page) => {
      await page.pinch('#map', { scale: 2 });
      await pause(300);
      return page.evaluate<number>('Math.round((__state.gapEnd / __state.gapStart / 2) * 100)');
    },
  },
  {
    name: 'pinch page x2',
    path: '/list',
    unit: '% zoom',
    needs: 'WebDriverAgent',
    run: async (page) => {
      await page.pinch(null, { scale: 2 });
      await pause(800);
      return page.evaluate<number>('Math.round(visualViewport.scale * 100)');
    },
  },
];

const phone = await connectSimulator();
console.log(`${phone.model}, fingers through ${phone.touch}, ${RUNS} runs each`);
try {
  for (const test of cases.filter((one) => !process.argv[3] || one.name.includes(process.argv[3]))) {
    if (test.needs && phone.touch !== test.needs) {
      console.log(`  ${test.name.padEnd(20)} needs ${test.needs}`);
      continue;
    }
    const seen = new Map<number, number>();
    let failed = 0;
    let lastError = '';
    for (let i = 0; i < RUNS; i++) {
      try {
        await phone.page.goto(`${base}${test.path}?${i}`);
        const value = await test.run(phone.page);
        seen.set(value, (seen.get(value) ?? 0) + 1);
      } catch (error) {
        failed++;
        lastError = (error as Error).message.split('\n')[0]!.slice(0, 90);
      }
    }
    const values = [...seen.keys()].sort((a, b) => a - b);
    const [most, times] = [...seen.entries()].sort((a, b) => b[1] - a[1])[0] ?? [NaN, 0];
    const odd = values
      .filter((value) => Math.abs(value - most) > Math.max(3, Math.abs(most) * 0.05))
      .map((value) => `${value} (${seen.get(value)}x)`);
    console.log(
      `  ${test.name.padEnd(20)} ${values[0]} to ${values.at(-1)} ${test.unit}, most often ${most} (${times}x)${failed ? `, ${failed} threw: ${lastError}` : ''}${odd.length ? ` | more than 5% off: ${odd.join(', ')}` : ''}`,
    );
  }
} finally {
  await phone.close();
  server.close();
}
