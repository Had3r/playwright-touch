import { defineConfig, devices } from '@playwright/test';
import { steadyScrollArgs } from 'playwright-touch';

// The switch that makes scroll distances exact, read for the Playwright installed here.
const args = await steadyScrollArgs();

export default defineConfig({
  testDir: 'tests',
  reporter: 'list',
  use: { ...devices['Pixel 7'], launchOptions: { args } },
});
