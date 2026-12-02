import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Duplex } from 'node:stream';
import { encode, type Plist } from '../src/ios/bplist.ts';
import { WebInspector } from '../src/ios/inspector.ts';

/** An inspector that says what a phone would: two applications, each with a page at the same address. */
function phoneLike(): Duplex {
  const framed = (selector: string, argument: Plist) => {
    const body = encode({ __selector: selector, __argument: argument });
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    return Buffer.concat([head, body]);
  };
  const page = (id: number, url: string) => ({
    WIRPageIdentifierKey: id,
    WIRTypeKey: 'WIRTypeWebPage',
    WIRTitleKey: 'a page',
    WIRURLKey: url,
  });
  let introduced = false;
  const stream = new Duplex({
    read() {},
    write(_chunk, _encoding, done) {
      if (!introduced) {
        introduced = true;
        stream.push(
          framed('_rpc_reportConnectedApplicationList:', {
            WIRApplicationDictionaryKey: {
              'PID:1': {
                WIRApplicationIdentifierKey: 'PID:1',
                WIRApplicationBundleIdentifierKey: 'com.apple.mobilesafari',
              },
              'PID:2': {
                WIRApplicationIdentifierKey: 'PID:2',
                WIRApplicationBundleIdentifierKey: 'com.example.reader',
              },
            },
          }),
        );
        stream.push(
          framed('_rpc_applicationSentListing:', {
            WIRApplicationIdentifierKey: 'PID:1',
            WIRListingKey: { 1: page(1, 'http://127.0.0.1:8100/status'), 2: page(2, 'https://example.com/') },
          }),
        );
        stream.push(
          framed('_rpc_applicationSentListing:', {
            WIRApplicationIdentifierKey: 'PID:2',
            WIRListingKey: { 1: page(1, 'http://127.0.0.1:8100/status') },
          }),
        );
      }
      done();
    },
  });
  return stream;
}

test('every listed page says which application it belongs to', async () => {
  const inspector = await WebInspector.open(async () => phoneLike(), 'silent');
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(inspector.knows('com.apple.mobilesafari'), true);
    assert.equal(inspector.knows('com.apple.mobilemail'), false);
    // Another app's web view at the start address is not Safari's tab, and is told apart by this.
    const atStart = inspector.pages().filter((one) => one.url.startsWith('http://127.0.0.1:8100/status'));
    assert.deepEqual(atStart.map((one) => one.bundle).sort(), ['com.apple.mobilesafari', 'com.example.reader']);
  } finally {
    await inspector.close();
  }
});

test('an inspector that says nothing is reported with the words given for it', async () => {
  const mute = () => new Duplex({ read() {}, write: (_chunk, _encoding, done) => done() });
  await assert.rejects(
    WebInspector.open(async () => mute(), 'switch it on'),
    /switch it on/,
  );
});
