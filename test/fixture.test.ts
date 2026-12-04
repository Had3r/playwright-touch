// The Playwright Test fixture, exercised the way a project would use it: a real `playwright test`
// run of a small project, whose report is then read for the outcome and for the steps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface Step {
  title: string;
  steps?: Step[];
}
interface Suite {
  suites?: Suite[];
  specs?: { title: string; ok: boolean; tests: { results: { steps?: Step[] }[] }[] }[];
}
const specsOf = (suite: Suite): NonNullable<Suite['specs']> => [
  ...(suite.specs ?? []),
  ...(suite.suites ?? []).flatMap(specsOf),
];
const titlesOf = (steps: Step[] = []): string[] => steps.flatMap((s) => [s.title, ...titlesOf(s.steps)]);

test('the touch fixture runs in Playwright Test and reports each gesture as a step', () => {
  const report = join(mkdtempSync(join(tmpdir(), 'pw-touch-fixture-')), 'report.json');
  const run = spawnSync('npx', ['playwright', 'test', '-c', 'test/fixture-project/playwright.config.ts'], {
    env: { ...process.env, FIXTURE_REPORT: report },
    encoding: 'utf8',
  });
  const specs = specsOf(JSON.parse(readFileSync(report, 'utf8')) as Suite);
  assert.equal(specs.length, 4, run.stdout + run.stderr);
  for (const spec of specs) assert.ok(spec.ok, `${spec.title} failed\n${run.stdout}${run.stderr}`);

  const steps = titlesOf(specs[0]!.tests[0]!.results[0]!.steps);
  assert.ok(steps.includes("touch.tap locator('#more')"), steps.join(' | '));
  assert.ok(steps.includes("touch.swipe left 200 px on locator('#carousel')"), steps.join(' | '));
  assert.ok(steps.includes('touch.swipe up 300 px on page'), steps.join(' | '));
});
