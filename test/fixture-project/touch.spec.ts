import { test, expect } from '../../src/playwright-test.ts';

const PAGE = `<meta name="viewport" content="width=device-width, initial-scale=1">
<body style="margin:0">
<button id="more" style="width:200px;height:60px" onclick="this.textContent='tapped'">more</button>
<div id="carousel" style="display:flex;overflow-x:auto;width:100vw">
  ${[1, 2, 3, 4, 5, 6].map((n) => `<div style="flex:0 0 80vw;height:200px;background:hsl(${n * 50} 60% 60%)">${n}</div>`).join('')}
</div>
<div style="height:3000px"></div>
<p id="far">far down</p>
<div style="height:3000px"></div>`;

test.beforeEach(async ({ page }) => {
  await page.setContent(PAGE);
});

test('tap, swipe on an element and swipe on the page', async ({ page, touch }) => {
  await touch.tap(page.locator('#more'));
  await expect(page.locator('#more')).toHaveText('tapped');

  await touch.swipe(page.locator('#carousel'), { direction: 'left', distance: 200 });
  await expect.poll(() => page.locator('#carousel').evaluate((el) => el.scrollLeft)).toBeGreaterThan(150);

  await touch.swipe({ direction: 'up', distance: 300 });
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(250);
});

test('a bare point works without naming the page', async ({ page, touch }) => {
  const box = (await page.locator('#more').boundingBox())!;
  await touch.tap({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await expect(page.locator('#more')).toHaveText('tapped');
});

test('the named gestures are on the fixture too', async ({ page, touch }) => {
  const swipes = await touch.swipeUntilVisible(page.locator('#far'));
  expect(swipes).toBeGreaterThan(0);
  await expect(page.locator('#far')).toBeInViewport();
});

test.describe('with fingers shown', () => {
  test.use({ touchOptions: { showFingers: true } });
  test('the layer for the dots is on the page', async ({ page, touch }) => {
    await touch.fling({ direction: 'up' });
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(300);
    await expect(page.locator('[data-playwright-touch="fingers"]')).toHaveCount(1);
  });
});
