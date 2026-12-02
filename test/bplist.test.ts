import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decode, encode, type Plist } from '../src/ios/bplist.ts';

const message: Plist = {
  __selector: '_rpc_forwardSocketData:',
  __argument: {
    WIRConnectionIdentifierKey: '3F2504E0-4F89-11D3-9A0C-0305E82C3301',
    WIRPageIdentifierKey: 7,
    WIRSocketDataKey: Buffer.from(
      JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'żółw '.repeat(40) } }),
    ),
    flags: [true, false, null, 1.5, 70000, 'zażółć gęślą jaźń', 'x'.repeat(300)],
  },
};

test('a message survives encoding and decoding', () => {
  assert.deepEqual(decode(encode(message)), message);
});

test('many objects need two-byte references and still survive', () => {
  const big: Plist = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`key${i}`, i * 1000]));
  assert.deepEqual(decode(encode(big)), big);
});

test(
  "Apple's own tool reads what we write, and we read what it writes",
  { skip: process.platform !== 'darwin' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'playwright-touch-plist-'));
    const file = join(dir, 'message.plist');
    const plain = {
      name: 'zażółć',
      count: 70000,
      ratio: 1.5,
      on: true,
      list: ['a', 2],
      nested: { deep: 'x'.repeat(40) },
    };
    writeFileSync(file, encode(plain));
    assert.deepEqual(
      JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' })),
      plain,
    );
    writeFileSync(file, JSON.stringify(plain));
    execFileSync('plutil', ['-convert', 'binary1', file]);
    assert.deepEqual(decode(readFileSync(file)), plain);
    rmSync(dir, { recursive: true });
  },
);

test('more than 65535 objects still survive', () => {
  const huge: Plist = Array.from({ length: 70_000 }, (_, i) => i);
  assert.deepEqual(decode(encode(huge)), huge);
});
