// A small stand-in for Chrome's debugging address that shows a client only the tabs it opens itself.
//
// Playwright attaches to every tab it is shown. On somebody's phone that means their tabs, and a
// single tab that has not loaded yet (Android keeps background tabs unloaded) makes the connection
// wait for ever. Here the owner's tabs are never attached to and never listed, so they can neither
// be read nor get in the way.
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** Writes one unfragmented WebSocket text frame, as a server (unmasked). */
function frame(text: string, opcode = 1): Buffer {
  const body = Buffer.from(text);
  const head =
    body.length < 126
      ? Buffer.from([0x80 | opcode, body.length])
      : body.length < 65536
        ? Buffer.from([0x80 | opcode, 126, body.length >> 8, body.length & 255])
        : Buffer.concat([Buffer.from([0x80 | opcode, 127]), bigLength(body.length)]);
  return Buffer.concat([head, body]);
}
function bigLength(length: number): Buffer {
  const out = Buffer.alloc(8);
  out.writeBigUInt64BE(BigInt(length));
  return out;
}

/** Reads the client's (masked) frames from a socket and hands over whole text messages. */
function reader(socket: Duplex, onText: (text: string) => void, onClose: () => void): void {
  let pending = Buffer.alloc(0);
  let parts: Buffer[] = [];
  socket.on('data', (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      if (pending.length < 2) return;
      const opcode = pending[0]! & 15;
      const final = (pending[0]! & 0x80) !== 0;
      const masked = (pending[1]! & 0x80) !== 0;
      let length = pending[1]! & 127;
      let offset = 2;
      if (length === 126) {
        if (pending.length < 4) return;
        length = pending.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (pending.length < 10) return;
        length = Number(pending.readBigUInt64BE(2));
        offset = 10;
      }
      const start = offset + (masked ? 4 : 0);
      if (pending.length < start + length) return;
      const body = Buffer.from(pending.subarray(start, start + length));
      if (masked) for (let i = 0; i < body.length; i++) body[i]! ^= pending[offset + (i & 3)]!;
      pending = pending.subarray(start + length);
      if (opcode === 8) return onClose();
      if (opcode === 9) socket.write(frame(body.toString(), 10));
      if (opcode <= 2) {
        parts.push(body);
        if (final) {
          onText(Buffer.concat(parts).toString());
          parts = [];
        }
      }
    }
  });
  socket.on('close', onClose);
  socket.on('error', onClose);
}

interface TargetInfo {
  targetId: string;
  type?: string;
  openerId?: string;
}
interface Message {
  id?: number;
  method?: string;
  sessionId?: string;
  params?: { sessionId?: string; targetId?: string; targetInfo?: TargetInfo };
  result?: { targetId?: string; sessionId?: string; targetInfos?: TargetInfo[] };
}

/**
 * Listens on a local port and relays to the browser at `browserPort`, hiding every tab that was
 * already open. Returns the port to connect to and a way to shut the relay down.
 */
export async function ownTabsOnly(browserPort: number): Promise<{ port: number; close(): void }> {
  if (typeof WebSocket !== 'function')
    throw new Error('playwright-touch: connecting to a phone needs Node.js 22 or newer.');
  const version = (await (
    await fetch(`http://127.0.0.1:${browserPort}/json/version`, { signal: AbortSignal.timeout(3000) })
  ).json()) as { webSocketDebuggerUrl: string };
  const browserUrl = version.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://127.0.0.1:${browserPort}`);
  const sockets = new Set<Duplex>();
  const upstreams = new Set<WebSocket>();

  const server = createServer((_request, response) => {
    // Playwright asks here for the address of the socket; it gets ours.
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ ...version, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser` }));
  });

  server.on('upgrade', (request: IncomingMessage, socket: Duplex) => {
    const key = request.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    const upstream = new WebSocket(browserUrl);
    upstreams.add(upstream);
    // Tabs are told apart by where they come from. A tab is the client's when the client asked the
    // browser for it, or when one of the client's tabs opened it. Every other tab is the owner's,
    // whether it was open before we arrived or appears later.
    const ours = new Set<string>();
    const creating = new Set<number>();
    /** Sessions on the browser itself, as opposed to on a tab. What they report about tabs is filtered like the main connection. */
    const browserSessions = new Set<string>();
    const attachingToBrowser = new Set<number>();
    /** News about tabs that arrived while the client was waiting for a tab it asked for: it may be that tab, or the owner's. */
    let held: { text: string; message: Message; targetId: string }[] = [];
    const early: string[] = [];
    let ready = false;
    // Requests of our own use ids far below anything a client sends, so the answers can be told apart.
    let own = -1;
    const overBrowser = (sessionId: string | undefined) => !sessionId || browserSessions.has(sessionId);
    const fromClient = (text: string) => {
      const message = JSON.parse(text) as Message;
      if (typeof message.id === 'number') {
        if (message.method === 'Target.createTarget') creating.add(message.id);
        if (message.method === 'Target.attachToBrowserTarget') attachingToBrowser.add(message.id);
      }
      // A client that names a tab which is not its own is told there is no such tab.
      if (
        overBrowser(message.sessionId) &&
        message.method?.startsWith('Target.') &&
        message.params?.targetId &&
        !ours.has(message.params.targetId)
      ) {
        socket.write(
          frame(
            JSON.stringify({
              id: message.id,
              sessionId: message.sessionId,
              error: { code: -32602, message: 'No target with given id found' },
            }),
          ),
        );
        return;
      }
      upstream.send(text);
    };
    const toBrowser = (text: string) => (ready ? fromClient(text) : early.push(text));
    const done = () => {
      sockets.delete(socket);
      upstreams.delete(upstream);
      socket.destroy();
      if (upstream.readyState <= 1) upstream.close();
    };
    /** Lets go of an owner's tab the browser attached us to, without leaving it waiting for a debugger. */
    const letGo = (message: Message) => {
      if (message.method !== 'Target.attachedToTarget' || !message.params?.sessionId) return;
      // A new tab is held until its debugger says go. Nobody else will, so say it before leaving,
      // or the owner's new tab would stay blank for as long as we are connected.
      upstream.send(
        JSON.stringify({ id: own--, method: 'Runtime.runIfWaitingForDebugger', sessionId: message.params.sessionId }),
      );
      upstream.send(
        JSON.stringify({
          id: own--,
          method: 'Target.detachFromTarget',
          params: { sessionId: message.params.sessionId },
        }),
      );
    };

    upstream.addEventListener('open', () => upstream.send(JSON.stringify({ id: own--, method: 'Target.getTargets' })));
    upstream.addEventListener('close', done);
    upstream.addEventListener('error', done);
    upstream.addEventListener('message', (event) => {
      let text = String(event.data);
      const message = JSON.parse(text) as Message;
      if (typeof message.id === 'number' && message.id < 0) {
        // The answer to our opening question marks the moment from which requests are passed on.
        // Any answer will do, an error included: what matters is that the browser is listening.
        if (!ready) {
          ready = true;
          for (const waiting of early.splice(0)) fromClient(waiting);
        }
        return;
      }
      if (typeof message.id === 'number') {
        if (attachingToBrowser.delete(message.id) && message.result?.sessionId)
          browserSessions.add(message.result.sessionId);
        if (creating.delete(message.id)) {
          if (message.result?.targetId) ours.add(message.result.targetId);
          // What was held back is now known for what it is. The client's own tab is announced
          // before the answer, the order a client expects; with no request left open, the rest is the owner's.
          const waiting = held;
          held = [];
          for (const one of waiting) {
            if (ours.has(one.targetId)) socket.write(frame(one.text));
            else if (creating.size > 0) held.push(one);
            else letGo(one.message);
          }
        }
        // A list of tabs is passed on with the client's own tabs only.
        if (message.result?.targetInfos) {
          message.result.targetInfos = message.result.targetInfos.filter(
            (info) => ours.has(info.targetId) || info.type === 'browser',
          );
          text = JSON.stringify(message);
        }
      }
      const info = message.params?.targetInfo;
      const targetId = info?.targetId ?? message.params?.targetId;
      // The browser itself is a target too, the one a client attaches to for a session of its own.
      if (
        overBrowser(message.sessionId) &&
        message.method?.startsWith('Target.') &&
        targetId &&
        info?.type !== 'browser' &&
        !ours.has(targetId)
      ) {
        if (info?.openerId && ours.has(info.openerId)) {
          ours.add(targetId);
        } else if (creating.size > 0) {
          held.push({ text, message, targetId });
          return;
        } else {
          letGo(message);
          return;
        }
      }
      socket.write(frame(text));
    });

    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash(
        'sha1',
      )
        .update(key + GUID)
        .digest('base64')}\r\n\r\n`,
    );
    reader(socket, toBrowser, done);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    port: typeof address === 'object' && address ? address.port : 0,
    close() {
      for (const upstream of upstreams) if (upstream.readyState <= 1) upstream.close();
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}
