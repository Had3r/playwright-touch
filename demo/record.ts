// Records the playground in an emulated phone and writes docs/demo.gif. Needs ffmpeg on the PATH.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { drag, fling, pinch, swipe } from '../src/index.ts';

const size = { width: 360, height: 640 };
const dir = mkdtempSync(join(tmpdir(), 'playwright-touch-'));
const browser = await chromium.launch({ channel: 'chrome', args: [`--window-size=${size.width},${size.height}`] });
const context = await browser.newContext({ viewport: size, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await context.newPage();
await page.setContent(readFileSync(new URL('./playground.html', import.meta.url), 'utf8'));

// Fingers leave no mark of their own, so the recording draws a dot under each touch.
await page.evaluate(() => {
  const dots = new Map<number, HTMLElement>();
  const draw = (event: TouchEvent) => {
    const down = new Set<number>();
    for (const touch of Array.from(event.touches)) {
      down.add(touch.identifier);
      let dot = dots.get(touch.identifier);
      if (!dot) {
        dot = document.createElement('div');
        dot.style.cssText =
          'position:fixed;z-index:9;width:36px;height:36px;margin:-18px 0 0 -18px;border-radius:50%;background:rgba(20,20,20,.35);border:2px solid rgba(255,255,255,.9);pointer-events:none';
        document.body.append(dot);
        dots.set(touch.identifier, dot);
      }
      dot.style.left = touch.clientX + 'px';
      dot.style.top = touch.clientY + 'px';
    }
    for (const [id, dot] of dots)
      if (!down.has(id)) {
        dot.remove();
        dots.delete(id);
      }
  };
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const)
    addEventListener(type, draw, { capture: true, passive: true });
});

// The browser hands over a frame whenever the picture changes; each one is kept with its time.
const cdp = await context.newCDPSession(page);
const frames: { file: string; at: number }[] = [];
cdp.on('Page.screencastFrame', (frame) => {
  const file = join(dir, `${String(frames.length).padStart(5, '0')}.png`);
  writeFileSync(file, Buffer.from(frame.data, 'base64'));
  frames.push({ file, at: frame.metadata.timestamp ?? 0 });
  void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', {
  format: 'png',
  maxWidth: size.width * 2,
  maxHeight: size.height * 2,
  everyNthFrame: 1,
});

// The map in the playground only measures the fingers. For the picture it gets a tile that grows
// and shrinks with the gap between them, the way a real map would. Page zoom is left out: the
// browser's screen capture does not show it.
await page.evaluate(() => {
  const map = document.getElementById('map')!;
  map.style.cssText += ';display:grid;place-items:center;overflow:hidden';
  map.innerHTML = '<div style="width:90px;height:90px;border-radius:12px;background:#47a;transition:none"></div>';
  const tile = map.firstElementChild as HTMLElement;
  const gap = (e: TouchEvent) =>
    Math.hypot(e.touches[0]!.clientX - e.touches[1]!.clientX, e.touches[0]!.clientY - e.touches[1]!.clientY);
  let size = 1,
    start = 0,
    startSize = 1;
  map.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      start = gap(e);
      startSize = size;
    }
  });
  map.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2 && start) {
      size = startSize * (gap(e) / start);
      tile.style.transform = `scale(${size})`;
    }
  });
});

const pause = (ms: number) => page.waitForTimeout(ms);
await pause(500);
await swipe(page.locator('#carousel'), { direction: 'left' });
await pause(500);
await fling(page.locator('#carousel'), { direction: 'left' });
await pause(1300);
await drag(page.locator('#card'), page.locator('#slot'), { hold: 400, duration: 700 });
await pause(600);
await pinch(page.locator('#map'), { scale: 2 });
await pause(700);
await pinch(page.locator('#map'), { scale: 0.5 });
await pause(700);

await cdp.send('Page.stopScreencast');
await context.close();
await browser.close();

const list = frames
  .map(
    (frame, i) =>
      `file '${frame.file}'\nduration ${Math.max(0.02, (frames[i + 1]?.at ?? frame.at + 0.5) - frame.at).toFixed(3)}`,
  )
  .join('\n');
writeFileSync(join(dir, 'frames.txt'), list + `\nfile '${frames.at(-1)!.file}'\n`);
execFileSync('ffmpeg', [
  '-y',
  '-loglevel',
  'error',
  '-f',
  'concat',
  '-safe',
  '0',
  '-i',
  join(dir, 'frames.txt'),
  '-vf',
  'fps=15,scale=300:533:flags=lanczos,split[a][b];[a]palettegen=max_colors=32:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
  'docs/demo.gif',
]);
rmSync(dir, { recursive: true });
console.log(`docs/demo.gif written from ${frames.length} frames`);
