// Small things every part of the simulator support needs.
import { execFile } from 'node:child_process';

/** Runs a command and returns what it printed. `missing` is what to say when the command is not installed. */
export function run(command: string, args: string[], missing: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && (error as NodeJS.ErrnoException).code === 'ENOENT')
        reject(new Error(`playwright-touch: ${missing}`));
      else if (error)
        reject(
          new Error(
            `playwright-touch: ${command} ${args.slice(0, 3).join(' ')} failed: ${(stderr || error.message).trim().split('\n')[0]}`,
          ),
        );
      else resolve(stdout);
    });
  });
}

export const simctl = (...args: string[]) =>
  run('xcrun', ['simctl', ...args], 'xcrun was not found. Install Xcode and its command line tools.');
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
