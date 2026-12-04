// The examples in the README are compiled against the package as it is now, so that a renamed
// option or a changed signature shows up here and not in somebody's editor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = `${root}.readme-check`;

// What an example may use without saying where it comes from. Each is declared only where the
// example does not declare it itself.
const GIVEN: Record<string, string> = {
  page: "declare const page: import('playwright-core').Page;",
  list: "declare const list: import('playwright-core').Locator;",
  phone: "declare const phone: import('playwright-touch').IosSimulator;",
  androidPhone: "declare const androidPhone: import('playwright-touch').AndroidPhone;",
  simulator: "declare const simulator: import('playwright-touch').IosSimulator;",
  url: 'declare const url: string;',
  defineConfig: 'declare function defineConfig<T>(config: T): T;',
  expect: "declare const expect: typeof import('@playwright/test').expect;",
};
const EVERYTHING = [
  'tap',
  'doubleTap',
  'rotate',
  'gesture',
  'showTouches',
  'findSmallTargets',
  'swipe',
  'fling',
  'drag',
  'longPress',
  'pinch',
  'coldLoad',
  'film',
  'watchVitals',
  'writeReport',
  'writeComparison',
  'findOverflow',
  'connectAndroid',
  'connectSimulator',
  'steadyScrollArgs',
  'swipeUntilVisible',
  'pullToRefresh',
  'edgeSwipe',
  'twoFingerSwipe',
  'isSynthetic',
];

test('every TypeScript example in the README compiles', () => {
  const blocks = [...readFileSync(`${root}README.md`, 'utf8').matchAll(/```ts\n([\s\S]*?)```/g)].map(
    (match) => match[1]!,
  );
  assert.ok(blocks.length >= 8, `found ${blocks.length} examples`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  try {
    blocks.forEach((block, index) => {
      // An example that imports from Playwright Test stands on its own; the package under test does not depend on it.
      if (block.includes("'@playwright/test'"))
        block = block.replace(
          /import \{([^}]*)\} from '@playwright\/test';/,
          "declare const test: { (name: string, body: (fixtures: { page: import('playwright-core').Page }) => Promise<void>): void; use(options: object): void }; declare const expect: (value: unknown) => any; declare const devices: Record<string, object>;",
        );
      const imported = new Set(
        [...block.matchAll(/import (?:type )?\{([^}]*)\}/g)].flatMap((match) =>
          match[1]!.split(',').map((name) => name.replace(/^\s*type\s+/, '').trim()),
        ),
      );
      const declared = (name: string) =>
        imported.has(name) || new RegExp(`(const|let|function|async function) ${name}\\b`).test(block);
      const missing = EVERYTHING.filter((name) => !declared(name) && new RegExp(`\\b${name}\\(`).test(block));
      const given = Object.entries(GIVEN)
        .filter(([name]) => !declared(name) && new RegExp(`\\b${name}\\b`).test(block))
        .map(([, line]) => line);
      const prelude = [missing.length ? `import { ${missing.join(', ')} } from 'playwright-touch';` : '', ...given]
        .filter(Boolean)
        .join('\n');
      writeFileSync(`${dir}/example-${index}.ts`, `${prelude}\n${block}\nexport {};\n`);
    });
    writeFileSync(
      `${dir}/tsconfig.json`,
      JSON.stringify({
        extends: '../tsconfig.json',
        compilerOptions: {
          paths: {
            'playwright-touch': ['../src/index.ts'],
            'playwright-touch/test': ['../src/playwright-test.ts'],
          },
          noUnusedLocals: false,
          noUnusedParameters: false,
        },
        include: ['*.ts'],
      }),
    );
    try {
      execFileSync('npx', ['tsc', '-p', dir], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
    } catch (error) {
      assert.fail(`the README does not compile:\n${(error as { stdout?: string }).stdout ?? String(error)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
