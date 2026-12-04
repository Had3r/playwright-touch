// A small Playwright Test project that uses the package's fixture, run by test/fixture.test.ts.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'touch.spec.ts',
  workers: 1,
  reporter: [['json', { outputFile: process.env.FIXTURE_REPORT }]],
  use: { ...devices['Pixel 7'], channel: process.env.PLAYWRIGHT_TOUCH_BUNDLED ? undefined : 'chrome' },
});
