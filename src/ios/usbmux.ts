// A real iPhone on the cable. macOS runs a service, usbmuxd, that carries connections to the phone
// over USB. The phone's own front door, lockdown, hands out its services to a Mac the owner has
// trusted. Both speak property lists written as XML.
import { connect, createServer, type Socket } from 'node:net';
import { connect as secureConnect } from 'node:tls';
import type { Duplex } from 'node:stream';
import { decode, type Plist } from './bplist.ts';

type Dict = { [key: string]: Plist };

const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescaped = (text: string) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

function element(value: Plist): string {
  if (Buffer.isBuffer(value)) return `<data>${value.toString('base64')}</data>`;
  if (typeof value === 'string') return `<string>${escaped(value)}</string>`;
  if (typeof value === 'number')
    return Number.isInteger(value) ? `<integer>${value}</integer>` : `<real>${value}</real>`;
  if (typeof value === 'boolean') return value ? '<true/>' : '<false/>';
  if (value === null) return '<string></string>';
  if (Array.isArray(value)) return `<array>${value.map(element).join('')}</array>`;
  return `<dict>${Object.entries(value)
    .map(([key, one]) => `<key>${escaped(key)}</key>${element(one)}`)
    .join('')}</dict>`;
}

/** Writes a property list as XML. */
export function toXml(value: Plist): Buffer {
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">${element(value)}</plist>\n`,
  );
}

/** Reads a property list written as XML. Dates are kept as text. */
export function fromXml(text: string): Plist {
  const tags = /<(\/?)(dict|array|key|string|integer|real|data|date|true|false)\s*(\/?)>/g;
  const early = () => new Error('playwright-touch: a property list from the iPhone ends too early.');
  const next = (): RegExpExecArray => {
    const found = tags.exec(text);
    if (!found) throw early();
    return found;
  };
  /** Where the closing tag starts. A missing one must not send the reader back to the beginning. */
  const closing = (tag: string): number => {
    const end = text.indexOf(`</${tag}>`, tags.lastIndex);
    if (end < 0) throw early();
    return end;
  };
  const value = (opening: RegExpExecArray): Plist => {
    const tag = opening[2]!;
    const empty = opening[3] === '/';
    if (tag === 'true') return true;
    if (tag === 'false') return false;
    if (tag === 'dict') {
      const dict: Dict = {};
      if (empty) return dict;
      for (let key = next(); key[1] !== '/'; key = next()) {
        if (key[2] !== 'key')
          throw new Error('playwright-touch: a property list from the iPhone has a value where a key belongs.');
        let name = '';
        // A key may be written empty, as <key/>.
        if (key[3] !== '/') {
          const end = closing('key');
          name = unescaped(text.slice(tags.lastIndex, end));
          tags.lastIndex = end + '</key>'.length;
        }
        dict[name] = value(next());
      }
      return dict;
    }
    if (tag === 'array') {
      const list: Plist[] = [];
      if (empty) return list;
      for (let item = next(); !(item[1] === '/' && item[2] === 'array'); item = next()) list.push(value(item));
      return list;
    }
    if (empty) return tag === 'data' ? Buffer.alloc(0) : '';
    const end = closing(tag);
    const body = text.slice(tags.lastIndex, end);
    tags.lastIndex = end + tag.length + 3;
    if (tag === 'integer' || tag === 'real') return Number(body);
    if (tag === 'data') return Buffer.from(body, 'base64');
    return unescaped(body);
  };
  tags.lastIndex = Math.max(0, text.indexOf('<plist'));
  return value(next());
}

const read = (bytes: Buffer): Plist =>
  bytes.subarray(0, 6).toString('latin1') === 'bplist' ? decode(bytes) : fromXml(bytes.toString('utf8'));

/** Hands out exactly as many bytes as asked for, as they arrive. */
class Bytes {
  #stream: Duplex;
  #pending = Buffer.alloc(0);
  #ended = false;
  #wake: (() => void) | null = null;
  #onData = (chunk: Buffer) => {
    this.#pending = Buffer.concat([this.#pending, chunk]);
    this.#wake?.();
  };
  #onEnd = () => {
    this.#ended = true;
    this.#wake?.();
  };

  constructor(stream: Duplex) {
    this.#stream = stream;
    stream.on('data', this.#onData);
    stream.on('close', this.#onEnd);
    stream.on('error', this.#onEnd);
  }

  async take(count: number, timeout = 10_000): Promise<Buffer> {
    for (const deadline = Date.now() + timeout; this.#pending.length < count;) {
      if (this.#ended) throw new Error('playwright-touch: the connection to the iPhone was closed.');
      if (Date.now() > deadline) throw new Error('playwright-touch: the iPhone did not answer in time.');
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
        setTimeout(resolve, 250);
      });
    }
    const out = this.#pending.subarray(0, count);
    this.#pending = this.#pending.subarray(count);
    return out;
  }

  /** Stops reading, so that the stream can be handed to someone else. What was read ahead is given back. */
  release(): void {
    if (this.#pending.length) this.#stream.unshift(this.#pending);
    this.#pending = Buffer.alloc(0);
    this.#stream.off('data', this.#onData);
    this.#stream.off('close', this.#onEnd);
    this.#stream.off('error', this.#onEnd);
  }
}

const MUX = '/var/run/usbmuxd';

/** One question to usbmuxd and its answer. The connection is left open for what follows. */
async function mux(): Promise<{ socket: Socket; bytes: Bytes; ask(message: Dict): Promise<Dict> }> {
  const socket = connect(MUX);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', () =>
      reject(new Error('playwright-touch: could not reach usbmuxd, the macOS service that talks to iPhones.')),
    );
  });
  const bytes = new Bytes(socket);
  let tag = 0;
  return {
    socket,
    bytes,
    async ask(message) {
      const body = toXml({ ClientVersionString: 'playwright-touch', ProgName: 'playwright-touch', ...message });
      // Sixteen bytes go first: the whole length, the protocol version, the kind (8 is a property list) and a tag.
      const head = Buffer.alloc(16);
      head.writeUInt32LE(16 + body.length, 0);
      head.writeUInt32LE(1, 4);
      head.writeUInt32LE(8, 8);
      head.writeUInt32LE(++tag, 12);
      socket.write(Buffer.concat([head, body]));
      const answer = await bytes.take(16);
      return read(await bytes.take(answer.readUInt32LE(0) - 16)) as Dict;
    },
  };
}

/** An iPhone on the cable. */
export interface Iphone {
  udid: string;
  /** The number usbmuxd gave it for as long as it stays plugged in. */
  id: number;
}

/** The iPhones connected by cable. */
export async function iphones(): Promise<Iphone[]> {
  const { socket, ask } = await mux();
  try {
    const listed = ((await ask({ MessageType: 'ListDevices' })).DeviceList ?? []) as Dict[];
    return listed
      .map((one) => ({ id: Number(one.DeviceID), properties: (one.Properties ?? {}) as Dict }))
      .filter((one) => one.properties.ConnectionType === 'USB')
      .map((one) => ({ udid: String(one.properties.SerialNumber), id: one.id }));
  } finally {
    socket.destroy();
  }
}

/** A connection to a port on the phone, carried over the cable. */
export async function tunnel(phone: Iphone, port: number): Promise<Socket> {
  const { socket, bytes, ask } = await mux();
  let answer: Dict;
  try {
    // usbmuxd wants the port with its two bytes swapped.
    answer = await ask({
      MessageType: 'Connect',
      DeviceID: phone.id,
      PortNumber: ((port & 0xff) << 8) | (port >> 8),
    });
  } catch (error) {
    socket.destroy();
    throw error;
  }
  if (answer.Number !== 0) {
    socket.destroy();
    // usbmuxd answers 2 when the device is gone and 3 when nothing listens on the port.
    throw new Error(
      answer.Number === 2
        ? 'playwright-touch: the iPhone is no longer on the cable.'
        : `playwright-touch: nothing answers on port ${port} of the iPhone.`,
    );
  }
  bytes.release();
  return socket;
}

/** Offers a port of the phone on this computer. Returns the local port and a way to stop. */
export async function forward(phone: Iphone, port: number): Promise<{ port: number; close(): void }> {
  const open = new Set<Socket>();
  let closed = false;
  const server = createServer((local) => {
    open.add(local);
    local.on('close', () => open.delete(local));
    local.on('error', () => local.destroy());
    tunnel(phone, port).then(
      (remote) => {
        // The local side may have gone, or everything been closed, while the tunnel was being made.
        if (closed || local.destroyed) return void remote.destroy();
        open.add(remote);
        remote.on('close', () => (open.delete(remote), local.destroy()));
        remote.on('error', () => remote.destroy());
        local.on('close', () => remote.destroy());
        local.pipe(remote).pipe(local);
      },
      () => local.destroy(),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  // A script that forgets to disconnect is not kept alive by the open port.
  server.unref();
  return {
    port: (server.address() as { port: number }).port,
    close() {
      closed = true;
      server.close();
      for (const socket of open) socket.destroy();
    },
  };
}

/** The phone's lockdown service, with a session open: reads values and starts services. */
export interface Lockdown {
  value(key: string): Promise<Plist>;
  /** Starts a service on the phone and returns the connection to it. */
  service(name: string): Promise<Duplex>;
  close(): void;
}

/**
 * Opens a session with the phone's lockdown service, as the Mac the owner trusted. The proof is
 * the pairing record macOS keeps for the phone, which usbmuxd hands over.
 */
export async function lockdown(phone: Iphone): Promise<Lockdown> {
  const asked = await mux();
  let record: Dict;
  try {
    const answer = await asked.ask({ MessageType: 'ReadPairRecord', PairRecordID: phone.udid });
    if (!Buffer.isBuffer(answer.PairRecordData)) {
      throw new Error(
        'playwright-touch: this Mac has never been paired with the iPhone. Unlock the phone, open it in Finder and choose Trust.',
      );
    }
    record = read(answer.PairRecordData) as Dict;
  } finally {
    asked.socket.destroy();
  }
  // The phone asks for a certificate from the pairing record. Phones sign theirs in ways newer
  // TLS libraries call too weak, hence the lowered security level; the phone is on a cable.
  const secured = (plain: Duplex) =>
    new Promise<Duplex>((resolve, reject) => {
      const secure = secureConnect(
        {
          socket: plain,
          cert: record.HostCertificate as Buffer,
          key: record.HostPrivateKey as Buffer,
          rejectUnauthorized: false,
          ciphers: 'DEFAULT@SECLEVEL=0',
        },
        () => resolve(secure),
      );
      // A phone that takes the connection and then says nothing would otherwise be waited for forever.
      const patience = setTimeout(() => {
        plain.destroy();
        reject(new Error('playwright-touch: the iPhone did not finish the encrypted connection in time.'));
      }, 10_000);
      secure.once('secureConnect', () => clearTimeout(patience));
      secure.once('error', () => {
        clearTimeout(patience);
        reject(new Error('playwright-touch: the iPhone refused the encrypted connection.'));
      });
    });

  let stream: Duplex = await tunnel(phone, 62078);
  let bytes = new Bytes(stream);
  const ask = async (message: Dict): Promise<Dict> => {
    const body = toXml({ Label: 'playwright-touch', ...message });
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    stream.write(Buffer.concat([head, body]));
    return read(await bytes.take((await bytes.take(4)).readUInt32BE(0))) as Dict;
  };
  const close = () => stream.destroy();
  try {
    const begin = () => ask({ Request: 'StartSession', HostID: record.HostID!, SystemBUID: record.SystemBUID! });
    let session = await begin();
    if (session.Error === 'InvalidHostID') {
      // The phone no longer knows this Mac. Asking it to pair with the record the Mac already has
      // puts the Trust question on its screen, or completes a pairing its owner has just allowed.
      const paired = await ask({
        Request: 'Pair',
        PairRecord: {
          DeviceCertificate: record.DeviceCertificate!,
          HostCertificate: record.HostCertificate!,
          HostID: record.HostID!,
          RootCertificate: record.RootCertificate!,
          SystemBUID: record.SystemBUID!,
        },
        PairingOptions: { ExtendedPairingErrors: true },
        ProtocolVersion: '2',
      }).catch((): Dict => ({ Error: 'no answer' }));
      if (paired.Error) {
        throw new Error(
          paired.Error === 'PasswordProtected'
            ? 'playwright-touch: the iPhone does not trust this Mac and is locked. Unlock it, choose Trust on its screen and try again.'
            : 'playwright-touch: the iPhone does not trust this Mac. Choose Trust on its screen and try again.',
        );
      }
      session = await begin();
    }
    if (session.Error === 'PasswordProtected')
      throw new Error('playwright-touch: the iPhone is locked. Unlock it and try again.');
    if (session.Error) throw new Error(`playwright-touch: the iPhone refused the session: ${String(session.Error)}`);
    if (session.EnableSessionSSL) {
      bytes.release();
      stream = await secured(stream);
      bytes = new Bytes(stream);
    }
  } catch (error) {
    close();
    throw error;
  }
  return {
    async value(key) {
      return (await ask({ Request: 'GetValue', Key: key })).Value ?? null;
    },
    async service(name) {
      const started = await ask({ Request: 'StartService', Service: name });
      if (started.Error === 'PasswordProtected')
        throw new Error('playwright-touch: the iPhone is locked. Unlock it and try again.');
      if (typeof started.Port !== 'number')
        throw new Error(
          `playwright-touch: the iPhone did not start ${name}: ${String(started.Error ?? 'no reason given')}`,
        );
      const plain = await tunnel(phone, started.Port);
      return started.EnableServiceSSL ? secured(plain) : plain;
    },
    close,
  };
}
