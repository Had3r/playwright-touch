// A client for Safari's Web Inspector, the channel Safari's own developer tools use. It lists the
// pages open in Safari and runs commands on one of them. Unlike a WebDriver session it does not
// take the page over, so real touches still reach it.
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { decode, encode, type Plist } from './bplist.ts';

type Arguments = { [key: string]: Plist };
/** Told to listeners in place of a message when the connection has ended. */
const CLOSED = '__closed';

/** A page Safari offers for inspection. */
export interface InspectablePage {
  app: string;
  /** The application the page belongs to, as in "com.apple.mobilesafari". Empty when it was not told. */
  bundle: string;
  id: number;
  title: string;
  url: string;
}

/** A connection to Safari's Web Inspector in a simulator: it knows the open pages and opens command channels to them. */
export class WebInspector {
  #socket: Duplex;
  #connection = randomUUID().toUpperCase();
  #pending = Buffer.alloc(0);
  #listeners = new Set<(selector: string, argument: Arguments) => void>();
  #apps = new Set<string>();
  #bundles = new Map<string, string>();
  #pages = new Map<string, InspectablePage>();

  private constructor(socket: Duplex) {
    this.#socket = socket;
    socket.on('data', (chunk: Buffer) => {
      this.#pending = Buffer.concat([this.#pending, chunk]);
      // Each message is a four-byte length followed by a binary property list.
      while (this.#pending.length >= 4 && this.#pending.length >= 4 + this.#pending.readUInt32BE(0)) {
        const size = this.#pending.readUInt32BE(0);
        const body = this.#pending.subarray(4, 4 + size);
        this.#pending = this.#pending.subarray(4 + size);
        try {
          const message = decode(body) as { __selector: string; __argument?: Arguments };
          this.#track(message.__selector, message.__argument ?? {});
          for (const listener of [...this.#listeners]) listener(message.__selector, message.__argument ?? {});
        } catch {
          // One message that cannot be read is skipped; the ones after it still count.
        }
      }
    });
    // When the simulator goes away, everyone waiting for an answer is told at once.
    const gone = () => {
      for (const listener of [...this.#listeners]) listener(CLOSED, {});
    };
    socket.on('close', gone);
    socket.on('error', gone);
  }

  /**
   * Connects to the inspector and introduces itself. A simulator offers its inspector as a socket
   * at a path; for a real iPhone, `dial` makes the connection and `silent` says what to tell the
   * user when the inspector does not answer, which on a phone means it is switched off.
   *
   * The simulator's inspector goes quiet for a while when a client that stayed only a few seconds
   * leaves, and a connection made in that time is never answered. Such a connection is held until
   * the quiet time has passed and then replaced, which takes about a quarter of a minute.
   */
  static async open(dial: string | (() => Promise<Duplex>), silent?: string): Promise<WebInspector> {
    const fromPath = async (path: string): Promise<Duplex> => {
      const socket = connect(path);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', () =>
          reject(new Error('playwright-touch: could not reach the Web Inspector of the simulator. Is it booted?')),
        );
      });
      return socket;
    };
    const attempt = async (patience: number): Promise<{ inspector: WebInspector; answered: boolean }> => {
      const socket = typeof dial === 'string' ? await fromPath(dial) : await dial();
      const inspector = new WebInspector(socket);
      let answered = false;
      const stop = inspector.on(() => (answered = true));
      inspector.send('_rpc_reportIdentifier:', {});
      for (const deadline = Date.now() + patience; !answered && Date.now() < deadline;)
        await new Promise((resolve) => setTimeout(resolve, 50));
      stop();
      return { inspector, answered };
    };
    let tried = await attempt(silent ? 4000 : 1500);
    for (let recovery = 0; !silent && !tried.answered && recovery < 2; recovery++) {
      // Hold the unanswered connection through the quiet time, let go, and give the inspector a moment.
      await new Promise((resolve) => setTimeout(resolve, 11_000));
      await tried.inspector.close();
      await new Promise((resolve) => setTimeout(resolve, 3000));
      tried = await attempt(4000);
    }
    if (tried.answered) return tried.inspector;
    await tried.inspector.close();
    throw new Error(
      silent ??
        'playwright-touch: the Web Inspector of the simulator does not answer. Wait a quarter of a minute and try again.',
    );
  }

  send(selector: string, argument: Arguments): void {
    const body = encode({
      __selector: selector,
      __argument: { WIRConnectionIdentifierKey: this.#connection, ...argument },
    });
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    this.#socket.write(Buffer.concat([head, body]));
  }

  on(listener: (selector: string, argument: Arguments) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Keeps the list of applications and their pages up to date from what the inspector announces. */
  #track(selector: string, argument: Arguments): void {
    const learn = (app: Plist | undefined, bundle?: Plist) => {
      if (typeof app !== 'string') return;
      if (typeof bundle === 'string') this.#bundles.set(app, bundle);
      if (this.#apps.has(app)) return;
      this.#apps.add(app);
      this.send('_rpc_forwardGetListing:', { WIRApplicationIdentifierKey: app });
    };
    if (selector === '_rpc_reportConnectedApplicationList:')
      for (const app of Object.values((argument.WIRApplicationDictionaryKey ?? {}) as { [key: string]: Arguments }))
        learn(app.WIRApplicationIdentifierKey, app.WIRApplicationBundleIdentifierKey);
    if (selector === '_rpc_applicationConnected:' || selector === '_rpc_applicationUpdated:')
      learn(argument.WIRApplicationIdentifierKey, argument.WIRApplicationBundleIdentifierKey);
    if (selector === '_rpc_applicationDisconnected:') {
      const app = String(argument.WIRApplicationIdentifierKey);
      this.#apps.delete(app);
      for (const key of [...this.#pages.keys()]) if (key.startsWith(app + '/')) this.#pages.delete(key);
    }
    if (selector === '_rpc_applicationSentListing:') {
      const app = String(argument.WIRApplicationIdentifierKey);
      for (const key of [...this.#pages.keys()]) if (key.startsWith(app + '/')) this.#pages.delete(key);
      for (const page of Object.values((argument.WIRListingKey ?? {}) as { [key: string]: Arguments })) {
        if (page.WIRTypeKey !== 'WIRTypeWebPage' && page.WIRTypeKey !== 'WIRTypePage') continue;
        const id = Number(page.WIRPageIdentifierKey);
        this.#pages.set(`${app}/${id}`, {
          app,
          bundle: this.#bundles.get(app) ?? '',
          id,
          title: String(page.WIRTitleKey ?? ''),
          url: String(page.WIRURLKey ?? ''),
        });
      }
    }
  }

  /** Asks every known application for its pages again. */
  refresh(): void {
    this.send('_rpc_getConnectedApplications:', {});
    for (const app of this.#apps) this.send('_rpc_forwardGetListing:', { WIRApplicationIdentifierKey: app });
  }

  /** Whether an application with this bundle identifier has announced itself to the inspector. */
  knows(bundle: string): boolean {
    return [...this.#bundles.values()].includes(bundle);
  }

  pages(): InspectablePage[] {
    return [...this.#pages.values()];
  }

  /** Waits until a page matching the test is listed. */
  async waitForPage(matches: (page: InspectablePage) => boolean, timeout = 15_000): Promise<InspectablePage> {
    for (let round = 0, deadline = Date.now() + timeout; Date.now() < deadline; round++) {
      const found = this.pages().find(matches);
      if (found) return found;
      // Safari does not always announce a new tab or a changed address, so ask again now and then.
      if (round % 5 === 4) this.refresh();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('playwright-touch: the page did not show up in the Web Inspector. Is it open in Safari?');
  }

  /** Opens a command channel to one page. */
  async attach(page: InspectablePage): Promise<InspectorSession> {
    const session = new InspectorSession(this, page);
    try {
      await session.ready;
    } catch (error) {
      session.close();
      throw error;
    }
    return session;
  }

  /**
   * Hangs up after everything already sent has gone out. Cutting the socket with a message still
   * on its way leaves the simulator's inspector deaf to the next connection.
   */
  close(): Promise<void> {
    return new Promise((resolve) => {
      this.#socket.once('close', () => resolve());
      this.#socket.end();
      setTimeout(() => {
        this.#socket.destroy();
        resolve();
      }, 500);
    });
  }
}

interface Reply {
  id?: number;
  method?: string;
  params?: {
    targetInfo?: { targetId: string; type: string; isProvisional?: boolean };
    targetId?: string;
    message?: string;
    oldTargetId?: string;
    newTargetId?: string;
  };
  result?: unknown;
  error?: { message: string };
}

/**
 * Commands for one page. Safari wraps each page in a "target" and expects commands to be passed on
 * to it; a navigation to another site swaps the target, and the session follows.
 */
export class InspectorSession {
  readonly ready: Promise<void>;
  #inspector: WebInspector;
  #page: InspectablePage;
  #sender = randomUUID().toUpperCase();
  #target = '';
  #next = 1;
  #waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  #events = new Set<(method: string, params: Record<string, unknown>) => void>();
  #stop: () => void;
  #abandon: (why: string) => void = () => {};
  /** Why no further command can be answered, once that is so. */
  #over: string | null = null;

  constructor(inspector: WebInspector, page: InspectablePage) {
    this.#inspector = inspector;
    this.#page = page;
    let announce!: () => void;
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('playwright-touch: the page did not accept the Web Inspector.')),
        10_000,
      );
      announce = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    /** Ends every command still waiting: its answer will not come any more. */
    const abandon = (this.#abandon = (why: string) => {
      const waiting = [...this.#waiting.values()];
      this.#waiting.clear();
      for (const waiter of waiting) waiter.reject(new Error(`playwright-touch: ${why}`));
    });
    this.#stop = inspector.on((selector, argument) => {
      if (selector === CLOSED) {
        this.#over = 'the connection to Safari ended.';
        return abandon(this.#over);
      }
      if (selector !== '_rpc_applicationSentData:' || argument.WIRDestinationKey !== this.#sender) return;
      const outer = JSON.parse((argument.WIRMessageDataKey as Buffer).toString()) as Reply;
      if (
        outer.method === 'Target.targetCreated' &&
        outer.params?.targetInfo?.type === 'page' &&
        !outer.params.targetInfo.isProvisional
      ) {
        this.#target = outer.params.targetInfo.targetId;
        announce();
      }
      // A navigation to another site swaps the page for a new one. Commands sent to the old one get no answer.
      if (outer.method === 'Target.didCommitProvisionalTarget' && outer.params?.newTargetId) {
        this.#target = outer.params.newTargetId;
        abandon('the page went somewhere else before it answered.');
      }
      if (outer.method === 'Target.targetDestroyed' && outer.params?.targetId === this.#target)
        abandon('the page was closed before it answered.');
      // Safari itself can refuse to pass a command on, for instance to a page that is gone.
      if (outer.id !== undefined && outer.error) {
        const waiter = this.#waiting.get(outer.id);
        this.#waiting.delete(outer.id);
        waiter?.reject(new Error(`playwright-touch: Safari refused the command: ${outer.error.message}`));
      }
      if (outer.method !== 'Target.dispatchMessageFromTarget' || !outer.params?.message) return;
      const inner = JSON.parse(outer.params.message) as Reply;
      if (inner.id !== undefined) {
        const waiter = this.#waiting.get(inner.id);
        this.#waiting.delete(inner.id);
        if (inner.error)
          waiter?.reject(new Error(`playwright-touch: Safari refused the command: ${inner.error.message}`));
        else waiter?.resolve(inner.result);
      } else if (inner.method)
        for (const listener of [...this.#events])
          listener(inner.method, (inner.params ?? {}) as Record<string, unknown>);
    });
    inspector.send('_rpc_forwardSocketSetup:', {
      WIRApplicationIdentifierKey: page.app,
      WIRPageIdentifierKey: page.id,
      WIRSenderKey: this.#sender,
      WIRAutomaticallyPause: false,
    });
  }

  #raw(message: object): void {
    this.#inspector.send('_rpc_forwardSocketData:', {
      WIRApplicationIdentifierKey: this.#page.app,
      WIRPageIdentifierKey: this.#page.id,
      WIRSenderKey: this.#sender,
      WIRSocketDataKey: Buffer.from(JSON.stringify(message)),
    });
  }

  /** Sends one inspector command to the page and waits for its answer. */
  command<T = unknown>(method: string, params: Record<string, unknown> = {}, timeout = 15_000): Promise<T> {
    // After the end nothing is sent: waiting fifteen seconds for an answer that cannot come helps nobody.
    if (this.#over) return Promise.reject(new Error(`playwright-touch: ${this.#over}`));
    const id = this.#next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new Error(`playwright-touch: Safari did not answer ${method}.`));
      }, timeout);
      this.#waiting.set(id, {
        resolve: (value) => (clearTimeout(timer), resolve(value as T)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      this.#raw({
        id,
        method: 'Target.sendMessageToTarget',
        params: { targetId: this.#target, message: JSON.stringify({ id, method, params }) },
      });
    });
  }

  onEvent(listener: (method: string, params: Record<string, unknown>) => void): () => void {
    this.#events.add(listener);
    return () => this.#events.delete(listener);
  }

  /** Runs an expression in the page and returns its value. A promise is waited for. */
  async evaluate<T = unknown>(expression: string): Promise<T> {
    type Answer = { result: { value?: T; description?: string; objectId?: string }; wasThrown?: boolean };
    // Safari evaluates first and waits for the promise as a second step.
    const started = await this.command<Answer>('Runtime.evaluate', {
      expression: `(async () => (${expression}))()`,
      returnByValue: false,
    });
    if (started.wasThrown || !started.result.objectId)
      throw new Error(`playwright-touch: the page threw: ${started.result.description ?? 'an error'}`);
    const answer = await this.command<Answer>(
      'Runtime.awaitPromise',
      { promiseObjectId: started.result.objectId, returnByValue: true },
      60_000,
    );
    // The page keeps the promise alive for us until told otherwise.
    void this.command('Runtime.releaseObject', { objectId: started.result.objectId }).catch(() => undefined);
    if (answer.wasThrown)
      throw new Error(`playwright-touch: the page threw: ${answer.result.description ?? 'an error'}`);
    return answer.result.value as T;
  }

  close(): void {
    this.#over = 'the session was closed.';
    this.#abandon(this.#over);
    this.#stop();
    this.#inspector.send('_rpc_forwardDidClose:', {
      WIRApplicationIdentifierKey: this.#page.app,
      WIRPageIdentifierKey: this.#page.id,
      WIRSenderKey: this.#sender,
    });
  }
}
