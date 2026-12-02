// The package describes the few parts of Playwright it uses instead of importing its types. A page
// from `@playwright/test`, `playwright` or `playwright-core` fits, and so does one from a project
// that ends up with two copies of Playwright installed.
/** A Chrome DevTools Protocol session, as much of it as the package uses. */
export interface CDPSession {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, listener: (payload: any) => void): unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  off(event: string, listener: (payload: any) => void): unknown;
}
/** A Playwright `Page`. */
export interface Page {
  viewportSize(): { width: number; height: number } | null;
  evaluate<R>(pageFunction: () => R | Promise<R>): Promise<R>;
  evaluate<R, A>(pageFunction: (argument: A) => R | Promise<R>, argument: A): Promise<R>;
  /** A script given as text, for code that must be the same in every browser. */
  evaluate<R>(script: string): Promise<R>;
  context(): { newCDPSession(page: never): Promise<CDPSession> };
}
/** A Playwright `Locator`. */
export interface Locator {
  boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null>;
  scrollIntoViewIfNeeded(): Promise<void>;
  evaluate<R>(pageFunction: (element: Element) => R): Promise<R>;
  evaluate<R, A>(pageFunction: (element: Element, argument: A) => R, argument: A): Promise<R>;
  page(): Page;
}

const sessions = new WeakMap<Page, Promise<CDPSession>>();
/** One DevTools session per page, opened on first use. Touch input and measurements go through it, so the browser must be Chromium. */
export function sessionOf(page: Page): Promise<CDPSession> {
  let session = sessions.get(page);
  if (!session) {
    session = page
      .context()
      .newCDPSession(page as never)
      .catch((error: Error) => {
        // A failure is not remembered: the next gesture gets to try again.
        sessions.delete(page);
        const browser = (page.context() as { browser?: () => { browserType?: () => { name?: () => string } } | null })
          .browser?.()
          ?.browserType?.()
          ?.name?.();
        if (browser && browser !== 'chromium')
          throw new Error(
            `playwright-touch works through the Chrome DevTools Protocol, which ${browser} does not offer. Use a Chromium-based browser.`,
          );
        throw new Error(
          `playwright-touch: could not open a DevTools session for the page: ${error.message.split('\n')[0]}`,
        );
      });
    sessions.set(page, session);
  }
  return session;
}
