import { readFileSync } from 'node:fs';
import { connectAndroid, drag, fling, longPress, pinch, swipe } from '../src/index.ts';
const read = (f: string) => 'data:text/html,' + encodeURIComponent(readFileSync(new URL(f, import.meta.url), 'utf8'));
const phone = await connectAndroid();
const page = await phone.newPage();
const state = () => page.evaluate(() => (window as any).__state);
await page.goto(read('./playground.html'));
await page.waitForTimeout(500);

await swipe(page.locator('#carousel'), { direction: 'left', distance: 200 });
await page.waitForTimeout(600);
const swiped = await page.evaluate(() => Math.round(document.getElementById('carousel')!.scrollLeft));
await page.evaluate(() => (document.getElementById('carousel')!.scrollLeft = 0));
await fling(page.locator('#carousel'), { direction: 'left', distance: 200 });
await page.waitForTimeout(2200);
console.log(
  `carousel: swipe ${swiped} px, fling ${await page.evaluate(() => Math.round(document.getElementById('carousel')!.scrollLeft))} px, page stayed at ${await page.evaluate(() => Math.round(scrollY))}`,
);

await longPress(page.locator('#press'), { duration: 900 });
let s = await state();
console.log(`long press: held ${s.held} ms, long-press menu events ${s.contextmenu}`);

await drag(page.locator('#card'), page.locator('#slot'), { hold: 400 });
const d = await page.evaluate(() => {
  const c = document.getElementById('card')!.getBoundingClientRect(),
    t = document.getElementById('slot')!.getBoundingClientRect();
  return [Math.round(Math.abs(c.left - t.left)), Math.round(Math.abs(c.top - t.top))];
});
console.log(`drag with hold: picked up ${(await state()).pickedUp}, card is ${d[0]},${d[1]} px from the slot`);

await pinch(page.locator('#map'), { scale: 2 });
s = await state();
console.log(`pinch on element: fingers ${s.maxFingers}, gap grew ${(s.gapEnd / s.gapStart).toFixed(2)} times`);

await page.goto(read('./page.html'));
await page.waitForTimeout(500);
await pinch(page, { scale: 2 });
await page.waitForTimeout(400);
console.log(`pinch on page: zoom ${await page.evaluate(() => visualViewport!.scale.toFixed(2))}`);
await phone.close();
