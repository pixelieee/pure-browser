// Session: what one daemon holds: a lazily connected browser and the order commands run in. Commands on one page run one
// at a time, so two callers never interleave input. Commands that name no page also run in the order they came, since
// each may change which page is current. A command that names a page waits for that page only, so a stuck page holds up
// nobody else.
import { RoutineFiles } from "./routine/file.js";
import { Records } from "./routine/record.js";
import { Routines } from "./routine/store.js";
import { type Browser, type BrowserTarget, type Connection, type Page, RefCounter, cancelled, connect } from "@pure-browser/driver";

/**
 * What a command waits for.
 * - "page": the page it names or, when it names none, everything before it and then the current page.
 * - "session": everything before it that named no page, but no page.
 * - "none": nothing, because it only looks, or closes a page that may be stuck.
 */
export type Waits = "page" | "session" | "none";

/** The browser state behind one daemon. */
export class Session {
  private connection: Connection | undefined;
  private connecting: Promise<Connection> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private left: string[] = [];
  /** Outlives a connection: after a reconnect, refs read in the lost browser are stale, not other elements. */
  private readonly refs = new RefCounter();

  /** What was done in this session, and the user's routines. */
  readonly routines: Routines;

  constructor(
    readonly name: string,
    readonly target: BrowserTarget,
    /** The folder of the user's routines. */
    routinesFolder: string,
  ) {
    this.routines = new Routines(new RoutineFiles(routinesFolder), new Records());
  }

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
    this.connecting ??= connect(this.target, `pure-browser ${this.name}`, this.refs).then(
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

  /**
   * Runs work once what it waits for is done. `work` gets the id of the page that is held for it: `page` when given,
   * else the current one; undefined when no page is open or none is held. Work whose `signal` aborts before its turn
   * does not run; on a held page it is also interrupted until it sends input (see Page.exclusive).
   */
  run<T>(work: (page?: string) => Promise<T>, waits: Waits = "page", page?: string, signal?: AbortSignal): Promise<T> {
    if (waits === "none") return work(page);
    const held = (id: string | undefined): Promise<T> => {
      const open = id === undefined ? undefined : this.connection?.browser.list().find((candidate) => candidate.id === id);
      return open ? open.exclusive(() => work(open.id), signal) : work(id);
    };
    if (waits === "page" && page !== undefined) return held(page);
    const result = this.queue.then(() => {
      if (signal?.aborted) throw cancelled();
      return waits === "page" ? held(this.connection?.browser.current) : work(page);
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Keeps what a cancelled command had already done, for the next caller: nobody is left to read its answer. */
  leave(note: string): void {
    this.left = [...this.left, note].slice(-3);
  }

  /** What cancelled commands left since the last call, oldest first. */
  takeLeft(): string[] {
    const left = this.left;
    this.left = [];
    return left;
  }

  /** Closes the session's pages and the browser connection. */
  async close(): Promise<void> {
    const connection = this.connection ?? (await this.connecting?.catch(() => undefined));
    this.connection = undefined;
    this.connecting = undefined;
    await connection?.close();
  }
}
