// What puts fingers on the simulator's screen: WebDriverAgent, or idb where there is none.
import { spawn } from 'node:child_process';
import { anotherDevice, describe, servedBy, type Simulator } from './device.ts';

/** A finger's way across the screen: where it lands, then where it is after each further stretch of time. */
export type Path = { x: number; y: number; ms: number }[];

/** What puts fingers on the screen. Points are in screen points. */
export interface Touch {
  name: 'WebDriverAgent' | 'idb';
  /** Several paths at once are several fingers. */
  perform(fingers: Path[]): Promise<void>;
  /** Two quick taps at one place, the way the system itself makes them. */
  doubleTap(at: { x: number; y: number }): Promise<void>;
  /** Starts watching the screen. Each new picture is handed over as a JPEG; the returned function stops it. */
  watch(onFrame: (jpeg: Buffer) => void): () => void;
  /** The application in front on the device, as in "com.apple.mobilesafari", where that can be asked. */
  front?(): Promise<string | null>;
  close(): Promise<void>;
}

/** Cuts a stream of JPEGs written one after another into pictures, by their start and end markers. */
function jpegs(onFrame: (jpeg: Buffer) => void): (chunk: Buffer) => void {
  let pending = Buffer.alloc(0);
  return (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      const start = pending.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
      const end = start < 0 ? -1 : pending.indexOf(Buffer.from([0xff, 0xd9]), start + 3);
      if (end < 0) return;
      onFrame(Buffer.from(pending.subarray(start, end + 2)));
      pending = pending.subarray(end + 2);
    }
  };
}

/**
 * Touch through a running WebDriverAgent: any number of fingers, each following its path exactly.
 * Null when none answers at `url`. One that runs for another device than `device` is refused.
 * `pictures` is where it streams the screen, when that is not port 9100 of the same host.
 */
export async function webDriverAgent(
  url: string,
  device: Pick<Simulator, 'name' | 'system'>,
  pictures?: string,
): Promise<Touch | null> {
  const call = async (method: string, path: string, body?: unknown, timeout = 60_000) => {
    const response = await fetch(url + path, {
      method,
      signal: AbortSignal.timeout(timeout),
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const answer = (await response.json()) as {
      value: { error?: string; message?: string; sessionId?: string } | null;
      sessionId?: string;
    };
    if (answer.value?.error) {
      const reason = String(answer.value.message ?? '').split('\n')[0];
      throw new Error(`playwright-touch: WebDriverAgent refused: ${answer.value.error} ${reason}`);
    }
    return answer;
  };
  const served = await servedBy(url);
  if (!served) return null;
  const other = anotherDevice(served, device);
  if (other) {
    throw new Error(
      `playwright-touch: the WebDriverAgent at ${url} is running for ${other}, not for ${describe(device)}. Stop it, or start one for this device.`,
    );
  }
  const running = served.session;
  // WebDriverAgent keeps one session. Whoever comes second joins it, and nobody ends it, so two
  // clients do not cut each other off.
  const created = running ? null : await call('POST', '/session', { capabilities: { alwaysMatch: {} } });
  const session = `/session/${running ?? created?.value?.sessionId ?? created?.sessionId}`;
  // After a gesture WebDriverAgent waits for the app to come to rest, which after a fling on a
  // real phone took nineteen seconds. The page says itself when it has stopped; nothing here waits.
  await call(
    'POST',
    `${session}/appium/settings`,
    { settings: { waitForIdleTimeout: 0, animationCoolOffTimeout: 0 } },
    5000,
  ).catch(() => undefined);
  return {
    name: 'WebDriverAgent',
    async perform(fingers) {
      const actions = fingers.map((path, index) => ({
        type: 'pointer',
        id: `finger${index}`,
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(path[0]!.x), y: Math.round(path[0]!.y) },
          { type: 'pointerDown', button: 0 },
          // A rest is a move to the same place. A "pause" before a move is not honoured: the finger
          // starts to creep at once.
          ...path.slice(1).map((step) => ({
            type: 'pointerMove',
            duration: Math.round(step.ms),
            x: Math.round(step.x),
            y: Math.round(step.y),
          })),
          { type: 'pointerUp', button: 0 },
        ],
      }));
      await call('POST', `${session}/actions`, { actions });
    },
    async doubleTap(at) {
      // Two taps written out as pointer actions arrive as one tap; WebDriverAgent's own double tap
      // is what Safari takes for one.
      await call('POST', `${session}/wda/doubleTap`, { x: Math.round(at.x), y: Math.round(at.y) });
    },
    watch(onFrame) {
      // WebDriverAgent serves the screen as a stream of pictures on its own port, at a steady
      // rate. Only pictures that differ from the one before are passed on.
      const stream = new URL(pictures ?? url);
      if (!pictures) stream.port = '9100';
      const stop = new AbortController();
      let last: Buffer | undefined;
      const cut = (chunk: Buffer) => {
        // Each picture is announced with its length, which is safer than looking for an end marker.
        pending = Buffer.concat([pending, chunk]);
        for (;;) {
          const head = pending.indexOf('\r\n\r\n');
          if (head < 0) return;
          const length = Number(/Content-Length: (\d+)/i.exec(pending.subarray(0, head).toString('latin1'))?.[1] ?? -1);
          if (length < 0) {
            pending = pending.subarray(head + 4);
            continue;
          }
          if (pending.length < head + 4 + length) return;
          const jpeg = Buffer.from(pending.subarray(head + 4, head + 4 + length));
          pending = pending.subarray(head + 4 + length);
          if (!last || !last.equals(jpeg)) onFrame(jpeg);
          last = jpeg;
        }
      };
      let pending = Buffer.alloc(0);
      void (async () => {
        try {
          await call(
            'POST',
            `${session}/appium/settings`,
            { settings: { mjpegServerFramerate: 30, mjpegScalingFactor: 30, mjpegServerScreenshotQuality: 60 } },
            5000,
          ).catch(() => undefined);
          const response = await fetch(stream, { signal: stop.signal });
          // A web stream is read with a reader; it can also be looped over, which the types here do not know yet.
          const reader = response.body!.getReader();
          for (let part = await reader.read(); !part.done; part = await reader.read()) cut(Buffer.from(part.value));
        } catch {
          // Stopped, or the stream is not there; the caller notices that no picture came.
        }
      })();
      return () => stop.abort();
    },
    async front() {
      const answer = (await call('GET', '/wda/activeAppInfo', undefined, 5000)) as unknown as {
        value: { bundleId?: string } | null;
      };
      return answer.value?.bundleId ?? null;
    },
    async close() {},
  };
}

/** Touch through idb: one finger, in a straight line at an even pace. */
export function idbTouch(idb: (...args: string[]) => Promise<string>, udid: string): Touch {
  return {
    name: 'idb',
    async perform(fingers) {
      if (fingers.length > 1)
        throw new Error(
          'playwright-touch: two fingers need WebDriverAgent running for the simulator; idb takes one finger.',
        );
      const path = fingers[0]!;
      const first = path[0]!;
      const last = path.at(-1)!;
      const seconds = (path.reduce((sum, step) => sum + step.ms, 0) / 1000).toFixed(3);
      const at = (point: { x: number; y: number }) => [String(Math.round(point.x)), String(Math.round(point.y))];
      // Straight within half a point: the points of a stroke are worked out, not typed in, so they
      // never lie on the line exactly.
      const length = Math.hypot(last.x - first.x, last.y - first.y);
      const off = (step: { x: number; y: number }) =>
        length === 0
          ? Math.hypot(step.x - first.x, step.y - first.y)
          : Math.abs((step.x - first.x) * (last.y - first.y) - (step.y - first.y) * (last.x - first.x)) / length;
      if (path.some((step) => off(step) > 0.5)) {
        throw new Error(
          'playwright-touch: a path that is not a straight line needs WebDriverAgent; idb moves a finger straight.',
        );
      }
      if (first.x === last.x && first.y === last.y) await idb('ui', 'tap', ...at(first), '--duration', seconds);
      else await idb('ui', 'swipe', ...at(first), ...at(last), '--duration', seconds, '--delta', '4');
    },
    async doubleTap(at) {
      // Each call starts a helper, so the taps are as close together as idb gets them.
      for (let tap = 0; tap < 2; tap++)
        await this.perform([
          [
            { ...at, ms: 0 },
            { ...at, ms: 50 },
          ],
        ]);
    },
    watch(onFrame) {
      // The simulator streams a JPEG whenever the picture changes.
      const stream = spawn(
        'idb',
        ['video-stream', '--format', 'mjpeg', '--compression-quality', '0.6', '--scale-factor', '0.3', '--udid', udid],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      );
      stream.stdout.on('data', jpegs(onFrame));
      return () => void stream.kill();
    },
    async close() {},
  };
}
