import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
// Not the synchronous kind: the pages the tool visits are served by this very process.
const run = (...args: string[]) =>
  new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 180_000 }, (error, stdout, stderr) =>
      resolve({ status: error ? ((error as { code?: number }).code ?? 1) : 0, stdout, stderr }),
    );
  });

let server: Server;
let origin = '';
before(async () => {
  server = createServer((request, response) => {
    const wide =
      request.url === '/wide' ? '<div id="banner" style="width:500px;height:40px;background:#c66"></div>' : '';
    const tiny =
      request.url === '/tiny'
        ? '<div style="display:flex;gap:2px;padding:40px"><button id="x" style="width:14px;height:14px;padding:0;border:0"></button><button id="y" style="width:14px;height:14px;padding:0;border:0"></button></div>'
        : '';
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        `<meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0"><h1>page</h1>${wide}${tiny}<div style="height:5000px"></div>`,
      );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => server.close());

test('without a command it explains itself', async () => {
  const result = await run();
  assert.equal(result.status, 0);
  assert.match(result.stdout, /playwright-touch report <url>/);
});

test('fits passes a page that fits and fails one that is too wide, naming the element', async () => {
  const good = await run('fits', origin + '/');
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.equal(good.stdout.match(/: fits/g)?.length, 3, 'three widths');
  const bad = await run('fits', origin + '/wide');
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /at 320 px: too wide: div#banner by 180 px/);
});

test('fits counts targets too small for a finger, and fails on them only when asked to', async () => {
  const told = await run('fits', origin + '/tiny');
  assert.equal(told.status, 0, told.stdout + told.stderr);
  assert.match(told.stdout, /at 320 px: fits \| targets too small for a finger: 2 \(button#x 14x14, button#y 14x14\)/);
  const strict = await run('fits', origin + '/tiny', '--targets');
  assert.equal(strict.status, 1);
  const clean = await run('fits', origin + '/', '--targets');
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /targets too small for a finger: none/);
});

test(
  'report writes a file with the devices it could reach',
  { skip: process.env.PLAYWRIGHT_TOUCH_SKIP_REPORT ? 'skipped on request' : false },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'playwright-touch-cli-'));
    const out = join(dir, 'report.html');
    const json = join(dir, 'report.json');
    const result = await run('report', origin + '/', '--out', out, '--json', json);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(existsSync(out));
    const numbers = JSON.parse(readFileSync(json, 'utf8')) as {
      url: string;
      devices: {
        device: string;
        vitals: { fcp: number | null };
        films: { frames: number; scrolledFor: number | null }[];
      }[];
    };
    assert.equal(numbers.url, origin + '/');
    const emulated = numbers.devices.find((one) => one.device.startsWith('Chrome, emulated'))!;
    assert.ok(
      emulated.vitals.fcp !== null && emulated.films[0]!.frames > 3 && emulated.films[0]!.scrolledFor !== null,
      JSON.stringify(emulated),
    );
    assert.ok(readFileSync(out, 'utf8').includes('Chrome, emulated phone on this computer'));
    rmSync(dir, { recursive: true });
  },
);

test('a mistyped option is explained in one line, without a stack trace', async () => {
  const result = await run('fits', origin + '/', '--nope');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /nope/);
  assert.ok(!/\n\s+at /.test(result.stderr), result.stderr);
});

test('fits tells a page that could not be opened from one that is too wide', async () => {
  const result = await run('fits', 'http://127.0.0.1:9/');
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /could not be opened/);
});

test("steady-args prints one switch that keeps Playwright's own names and adds ours", async () => {
  const result = await run('steady-args');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout.trim(), /^--disable-features=\S*PaintHolding\S*ResamplingScrollEvents$/);
});
