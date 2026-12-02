import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fromXml, toXml } from '../src/ios/usbmux.ts';
import type { Plist } from '../src/ios/bplist.ts';

const message: Plist = {
  Request: 'StartSession',
  HostID: '3F2504E0-4F89-11D3-9A0C-0305E82C3301',
  Label: 'a <label> & "more"',
  Port: 62078,
  Ratio: 1.5,
  EnableSessionSSL: true,
  Quiet: false,
  Certificate: Buffer.from('-----BEGIN CERTIFICATE-----\nżółw\n-----END CERTIFICATE-----\n'),
  Devices: [{ DeviceID: 3, Properties: { ConnectionType: 'USB', SerialNumber: '00008101-000A1B2C3D4E5F60' } }, {}],
  Empty: [],
};

test('a property list survives being written as XML and read back', () => {
  assert.deepEqual(fromXml(toXml(message).toString('utf8')), message);
});

test('what the phone sends is read: self-closing tags, line breaks inside data, dates as text', () => {
  const sent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Name</key>
	<string/>
	<key>Paired</key>
	<true/>
	<key>List</key>
	<array/>
	<key>Inner</key>
	<dict/>
	<key>When</key>
	<date>2026-11-30T12:00:00Z</date>
	<key>Bag</key>
	<data>
	aGVsbG8g
	d29ybGQ=
	</data>
	<key>Text</key>
	<string>a &lt;b&gt; &amp; &quot;c&quot;</string>
</dict>
</plist>`;
  assert.deepEqual(fromXml(sent), {
    Name: '',
    Paired: true,
    List: [],
    Inner: {},
    When: '2026-11-30T12:00:00Z',
    Bag: Buffer.from('hello world'),
    Text: 'a <b> & "c"',
  });
});

test('a list cut short is refused instead of read as something else', () => {
  assert.throws(() => fromXml('<plist version="1.0"><dict><key>A</key>'), /ends too early/);
});

test('an element without its closing tag is refused, not read forever', () => {
  // Each of these once sent the reader back to the start of the text: the first looped without
  // end, the other two ran out of stack.
  for (const cut of [
    '<plist version="1.0"><dict><key>A</key><string>abc',
    '<plist version="1.0"><dict><key>A',
    '<plist version="1.0"><array><data>abc',
  ])
    assert.throws(() => fromXml(cut), /ends too early/, cut);
});

test('an empty key written as one tag is an empty key', () => {
  assert.deepEqual(
    fromXml('<plist version="1.0"><dict><key/><string>a</string><key>B</key><string>b</string></dict></plist>'),
    {
      '': 'a',
      B: 'b',
    },
  );
});

test('a value where a key belongs is refused', () => {
  assert.throws(() => fromXml('<plist version="1.0"><dict><string>a</string></dict></plist>'), /where a key belongs/);
});

test('macOS reads what this writes', { skip: process.platform !== 'darwin' }, () => {
  const folder = mkdtempSync(join(tmpdir(), 'usbmux-'));
  try {
    const file = join(folder, 'message.plist');
    writeFileSync(file, toXml(message));
    const read = JSON.parse(
      execFileSync('plutil', ['-extract', 'Devices', 'json', '-o', '-', file], { encoding: 'utf8' }),
    ) as unknown;
    assert.deepEqual(read, message.Devices);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
