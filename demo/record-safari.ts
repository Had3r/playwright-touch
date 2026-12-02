// Records the playground in Safari in a booted iPhone simulator and writes docs/demo-safari.gif.
// Needs WebDriverAgent running for the simulator (two fingers) and ffmpeg on the PATH.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectSimulator } from '../src/index.ts';

const html = readFileSync(new URL('./playground.html', import.meta.url), 'utf8');
const server = createServer((_request, response) => response.writeHead(200, { 'content-type': 'text/html' }).end(html));
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const phone = await connectSimulator();
const { page } = phone;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const dir = mkdtempSync(join(tmpdir(), 'playwright-touch-'));

try {
  await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
  // Fingers leave no mark of their own, so the recording draws a dot under each touch, and gives
  // the map a tile that grows and shrinks with the gap between two fingers.
  await page.evaluate(`(() => {
    const dots = new Map();
    const draw = (event) => {
      const down = new Set();
      for (const touch of Array.from(event.touches)) {
        down.add(touch.identifier);
        let dot = dots.get(touch.identifier);
        if (!dot) {
          dot = document.createElement('div');
          dot.style.cssText = 'position:fixed;z-index:9;width:36px;height:36px;margin:-18px 0 0 -18px;border-radius:50%;background:rgba(20,20,20,.35);border:2px solid rgba(255,255,255,.9);pointer-events:none';
          document.body.append(dot);
          dots.set(touch.identifier, dot);
        }
        dot.style.left = touch.clientX + 'px';
        dot.style.top = touch.clientY + 'px';
      }
      for (const [id, dot] of dots) if (!down.has(id)) { dot.remove(); dots.delete(id); }
    };
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) addEventListener(type, draw, { capture: true, passive: true });
    const map = document.getElementById('map');
    map.style.cssText += ';display:grid;place-items:center;overflow:hidden';
    map.innerHTML = '<div style="width:90px;height:90px;border-radius:12px;background:#47a"></div>';
    const tile = map.firstElementChild;
    const gap = (e) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    let size = 1, start = 0, startSize = 1;
    map.addEventListener('touchstart', (e) => { if (e.touches.length === 2) { start = gap(e); startSize = size; } });
    map.addEventListener('touchmove', (e) => { if (e.touches.length === 2 && start) { size = startSize * (gap(e) / start); tile.style.transform = 'scale(' + size + ')'; } });
  })()`);

  const film = await page.film(
    async () => {
      await pause(400);
      await page.swipe({ direction: 'left', on: '#carousel' });
      await pause(400);
      await page.fling({ direction: 'left', on: '#carousel' });
      await pause(1200);
      await page.drag('#card', '#slot', { hold: 450, duration: 700 });
      await pause(500);
      await page.pinch('#map', { scale: 2 });
      await pause(500);
      await page.pinch('#map', { scale: 0.5 });
    },
    { settle: 800 },
  );

  const list = film.frames.map((frame, i) => {
    const file = join(dir, `${String(i).padStart(5, '0')}.jpg`);
    writeFileSync(file, frame.jpeg);
    return `file '${file}'\nduration ${Math.max(0.02, ((film.frames[i + 1]?.at ?? frame.at + 500) - frame.at) / 1000).toFixed(3)}`;
  });
  writeFileSync(
    join(dir, 'frames.txt'),
    list.join('\n') + `\nfile '${join(dir, String(film.frames.length - 1).padStart(5, '0'))}.jpg'\n`,
  );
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
    'fps=12,scale=280:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=48:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
    'docs/demo-safari.gif',
  ]);
  console.log(`docs/demo-safari.gif written from ${film.frames.length} frames, fingers through ${phone.touch}`);
} finally {
  rmSync(dir, { recursive: true });
  await phone.close();
  server.close();
}
