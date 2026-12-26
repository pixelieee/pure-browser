// Session: what one daemon holds: a lazily connected browser and a queue that runs commands one at a time, so
// two callers can never interleave input on the same page.
import { type Browser, type BrowserTarget, type Connection, type Page, RefCounter, connect } from "@webhand/driver";

/** The browser state behind one daemon. */
export class Session {
  private connection: Connection | undefined;
  private connecting: Promise<Connection> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  /** Outlives a connection: after a reconnect, refs read in the lost browser are stale, not other elements. */
  private readonly refs = new RefCounter();

  constructor(
    readonly name: string,
    readonly target: BrowserTarget,
  ) {}

  /** True once a browser is connected. */
  get connected(): boolean {
    return this.connection !== undefined;
  }

  /** How the browser is connected, or undefined before the first command that needs it. */
  get describe(): string | undefined {
    return this.connection?.describe;
  }

  /** The browser, connecting on first use. */
  async browser(): Promise<Browser> {
    if (this.connection?.browser.transport.isClosed()) {
      // The browser went away (crashed, closed, extension reloaded). Reconnect instead of failing every command.
      await this.connection.close().catch(() => undefined);
      this.connection = undefined;
      this.connecting = undefined;
    }
    if (this.connection) return this.connection.browser;
    this.connecting ??= connect(this.target, `webhand ${this.name}`, this.refs).then(
      (connection) => {
        this.connection = connection;
        return connection;
      },
      (error: unknown) => {
        this.connecting = undefined;
        throw error;
      },
    );
    return (await this.connecting).browser;
  }

  /** A page by id, or the current page. */
  async page(id?: string): Promise<Page> {
    return (await this.browser()).page(id);
  }

  /** Runs work after everything queued before it. */
  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work, work);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Closes the session's pages and the browser connection. */
  async close(): Promise<void> {
    const connection = this.connection ?? (await this.connecting?.catch(() => undefined));
    this.connection = undefined;
    this.connecting = undefined;
    await connection?.close();
  }
}
