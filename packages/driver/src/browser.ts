// Browser: the pages one pure-browser session owns in one browser, over one Transport. Pages get short ids (p1, p2,
// ...) that never repeat within a session. Popups opened by an owned page are adopted automatically and show up in
// the opener's action effects. A tab that the session did not open is touched only when the program that uses the
// driver lends it (adoptPage), and is never closed: the session lets go of it. The same goes for its popups, since the
// user may have opened them.
import { PureBrowserError } from "./errors.js";
import { Page } from "./page.js";
import { RefCounter } from "./refs.js";
import type { OpenedTarget, Transport } from "./transport/transport.js";

/** The pages of one session. Create with Browser.open. */
export class Browser {
  private counter = 0;
  private currentId: string | undefined;
  private readonly pages = new Map<string, Page>();
  private readonly byTarget = new Map<string, Page>();
  /** Target ids of the tabs that are lent. */
  private readonly lent = new Set<string>();
  /** Tabs that are being attached to, so that none is attached to twice. */
  private readonly adopting = new Map<string, Promise<Page>>();
  private readonly unsubscribe: (() => void)[] = [];

  private constructor(
    readonly transport: Transport,
    /** Tab group name in the extension; ignored by a launched browser. */
    readonly group: string,
    private readonly refs: RefCounter,
  ) {
    this.unsubscribe.push(transport.onPageOpened((target) => void this.onOpened(target)));
    this.unsubscribe.push(transport.onPageGone((targetId, reason) => this.onGone(targetId, reason)));
  }

  /** Wraps a connected transport. Pass the ref counter of an earlier connection to keep its refs from being reused. */
  static open(transport: Transport, group = "pure-browser", refs = new RefCounter()): Browser {
    return new Browser(transport, group, refs);
  }

  /** Opens a new blank page and makes it current. */
  async newPage(): Promise<Page> {
    const target = await this.transport.openPage(this.group);
    return this.register(target);
  }

  /** Takes a tab that exists already, by the target id that the transport knows it by, and makes it current. It is only lent. */
  async adoptPage(targetId: string): Promise<Page> {
    if (!this.byTarget.has(targetId)) this.lent.add(targetId);
    const page = await this.adopt(targetId);
    this.currentId = page.id;
    return page;
  }

  /** The page with the given id, or the current page. Throws NO_PAGE or PAGE_NOT_FOUND. */
  page(id?: string): Page {
    const wanted = id ?? this.currentId;
    if (wanted === undefined) throw new PureBrowserError("NO_PAGE", "No page is open. Open one with `open <url>`.");
    const page = this.pages.get(wanted);
    if (!page) {
      const known = [...this.pages.keys()].join(", ") || "none";
      throw new PureBrowserError("PAGE_NOT_FOUND", `No page ${wanted}. Open pages: ${known}.`);
    }
    return page;
  }

  /** The current page id, if any. */
  get current(): string | undefined {
    return this.currentId;
  }

  /** Open pages, oldest first. */
  list(): Page[] {
    return [...this.pages.values()];
  }

  /** Makes a page current. */
  select(id: string): Page {
    const page = this.page(id);
    this.currentId = page.id;
    return page;
  }

  /**
   * Ends one page: closes its tab, or lets go of it when it is lent. True when the tab was closed. The next current page
   * is the most recently opened remaining one.
   */
  async closePage(id?: string): Promise<boolean> {
    const page = this.page(id);
    const own = !this.lent.has(page.targetId);
    await this.end(page);
    this.forget(page, own ? "closed by pure-browser" : "given back by pure-browser");
    return own;
  }

  /** Closes the pages that this session opened, lets go of those it was lent, and disconnects. */
  async close(): Promise<void> {
    await Promise.all(this.list().map((page) => this.end(page)));
    for (const unsubscribe of this.unsubscribe) unsubscribe();
    for (const page of this.list()) this.forget(page, "the session ended");
    await this.transport.close();
  }

  private async end(page: Page): Promise<void> {
    const ended = this.lent.has(page.targetId) ? this.transport.releasePage(page.targetId) : this.transport.closePage(page.targetId);
    await ended.catch(() => undefined);
  }

  /** The page of a tab that exists already, attached to only once. */
  private adopt(targetId: string): Promise<Page> {
    const known = this.byTarget.get(targetId);
    if (known) return Promise.resolve(known);
    let adopting = this.adopting.get(targetId);
    if (!adopting) {
      adopting = this.transport
        .adoptPage(targetId)
        .then((target) => this.register(target))
        .catch((error: unknown) => {
          this.lent.delete(targetId);
          throw error;
        })
        .finally(() => this.adopting.delete(targetId));
      this.adopting.set(targetId, adopting);
    }
    return adopting;
  }

  private async register(target: { targetId: string; sessionId: string }): Promise<Page> {
    const page = await Page.attach(`p${++this.counter}`, this.transport, target, this.refs);
    this.pages.set(page.id, page);
    this.byTarget.set(page.targetId, page);
    this.currentId = page.id;
    return page;
  }

  private async onOpened(target: OpenedTarget): Promise<void> {
    const opener = this.byTarget.get(target.openerTargetId);
    if (!opener || this.byTarget.has(target.targetId)) return;
    try {
      if (this.lent.has(opener.targetId)) this.lent.add(target.targetId);
      const page = await this.adopt(target.targetId);
      opener.recordOpened(page);
    } catch {
      // The popup closed before it could be adopted; there is nothing to report.
    }
  }

  private onGone(targetId: string, reason: string): void {
    const page = this.byTarget.get(targetId);
    if (page) this.forget(page, reason);
  }

  private forget(page: Page, reason: string): void {
    page.markClosed(reason);
    this.pages.delete(page.id);
    this.byTarget.delete(page.targetId);
    this.lent.delete(page.targetId);
    if (this.currentId === page.id) this.currentId = [...this.pages.keys()].at(-1);
  }
}
