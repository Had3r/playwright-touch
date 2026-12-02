// Which simulators there are, and which WebDriverAgent serves which of them.
import { simctl } from './tools.ts';

/** A simulator Xcode has installed. */
export interface Simulator {
  udid: string;
  name: string;
  state: string;
  /** The iOS version it runs, as in "26.5". */
  system: string;
}

/** The simulators that can be booted, ordered by the system they run, the newest last. */
export async function simulators(): Promise<Simulator[]> {
  const listed = JSON.parse(await simctl('list', 'devices', 'available', '-j')) as {
    devices: Record<string, { udid: string; name: string; state: string }[]>;
  };
  return Object.keys(listed.devices)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .flatMap((runtime) => {
      // The runtime's name ends in the system version, as in "…SimRuntime.iOS-26-5".
      const system = /iOS-([\d-]+)$/.exec(runtime)?.[1]?.replace(/-/g, '.') ?? '';
      return listed.devices[runtime]!.map(({ udid, name, state }) => ({ udid, name, state, system }));
    });
}

/** Boots the simulator if it is not running, without opening the Simulator window, and waits until it is up. */
export async function boot(device: Simulator): Promise<void> {
  if (device.state !== 'Booted') await simctl('boot', device.udid);
  await simctl('bootstatus', device.udid);
}

/** The device a running WebDriverAgent serves. */
export interface Served {
  name?: string;
  system: string;
  /** The session it already has, if any. */
  session?: string;
}

/** Asks the WebDriverAgent at `url` which device it serves. Null when nothing answers there. */
export async function servedBy(url: string): Promise<Served | null> {
  const ask = (path: string, timeout: number) =>
    fetch(url + path, { signal: AbortSignal.timeout(timeout) }).then((response) => response.json() as Promise<unknown>);
  let status: { sessionId?: string | null; value?: { os?: { version?: string } } | null };
  try {
    status = (await ask('/status', 1500)) as typeof status;
  } catch {
    return null;
  }
  const info = (await ask('/wda/device/info', 5000).catch(() => null)) as { value?: { name?: string } | null } | null;
  return { name: info?.value?.name, system: status.value?.os?.version ?? '', session: status.sessionId ?? undefined };
}

/**
 * One WebDriverAgent serves one device. Left running for another simulator, it would put the
 * fingers on that one while the page is read from this one. Two simulators may share a name and
 * differ in the system they run, so both are compared. Returns a description of the other device,
 * or null when it is the wanted one.
 */
export function anotherDevice(served: Served, wanted: Pick<Simulator, 'name' | 'system'>): string | null {
  // A wanted device without a name is one whose name the agent is not told, as on a phone.
  const otherName = !!served.name && !!wanted.name && served.name !== wanted.name;
  const otherSystem = !!served.system && !!wanted.system && served.system !== wanted.system;
  if (!otherName && !otherSystem) return null;
  return `${served.name ?? 'another device'}${served.system ? ` with iOS ${served.system}` : ''}`;
}

/** How a simulator is named in messages. */
export const describe = (device: Pick<Simulator, 'name' | 'system'>) =>
  `${device.name}${device.system ? ` with iOS ${device.system}` : ''}`;
