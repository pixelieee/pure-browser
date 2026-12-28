// Page: one tab, reached through one root session plus a child session per out-of-process iframe. It tracks what the
// rest of the driver needs to act safely: the document epoch (refs are bound to it), main-frame loading, open
// dialogs, the network log, and where each frame sits in the top-level viewport.
import type { PageState } from "@pure-browser/protocol";
import { cancelled, PureBrowserError } from "./errors.js";
import type { FrameNodes } from "./frames.js";
import { isWrite, NetworkLog } from "./network.js";
import { ACTIVE_ELEMENT } from "./pagescripts.js";
import { type RefCounter, RefTable } from "./refs.js";
import { type CdpEvent, type Transport, TransportError } from "./transport/transport.js";

/** A child session for an out-of-process iframe. */
interface ChildFrame {
  sessionId: string;
  /** The session that hosts the iframe element. */
  parentSessionId: string;
  frameId: string;
}

/** A resolved element: the session it lives in and its backend node. */
export interface ElementHandle {
  sessionId: string;
  backendNodeId: number;
}

/** Result of Runtime.evaluate / callFunctionOn, as much as the driver reads. */
interface EvalResult {
  result: { type: string; value?: unknown; objectId?: string; subtype?: string; description?: string };
  exceptionDetails?: { text: string; exception?: { description?: string; value?: unknown } };
}

/** A pending JavaScript dialog. */
export interface DialogState {
  type: "alert" | "confirm" | "prompt" | "beforeunload";
  message: string;
}

/** A page opened by this page, recorded for action effects. */
export interface OpenedRecord {
  seq: number;
  page: Page;
}

/** Limits for calls that differ from the default: a server may be slow to answer a navigation, a script may wait. */
const NAVIGATE_MS = 25_000;
const SCRIPT_MS = 25_000;
/** The title is a courtesy in every report; a page that is stuck must not hold the report for it. */
const TITLE_MS = 2000;
/** How long after the page asked for a popup to wait for it: Chrome may need longer to create it than a page is quiet. */
const POPUP_MS = 2000;
/** How long a cancelled command that has sent input still listens for what the input caused. */
const AFTER_CANCEL_MS = 500;

const BRACKET_CODE = /^\[([A-Z_]+)\]\s*/;
/** The longest wait for the script that a dialog held. */
const RESUME_MS = 3000;

/** One tab owned by a session. Create with Page.attach. */
export class Page {
  readonly network = new NetworkLog();
  readonly refs: RefTable;
  /** Snapshot lines from the last snapshot, for diffs. */
  lastSnapshot: string[] | undefined;
  /** What the last snapshot was made from, to describe the elements that the caller saw in it. */
  lastFrames: FrameNodes | undefined;
  url = "about:blank";
  private epochCounter = 0;
  private mainFrameId = "";
  private loaderId = "";
  private loading = false;
  /** The main document's DOMContentLoaded has fired: what is left of its load (images, iframes) does not hold settling. */
  private domReady = true;
  private dialogState: DialogState | undefined;
  private closedReason: string | undefined;
  private readonly children = new Map<string, ChildFrame>();
  private readonly openedLog: OpenedRecord[] = [];
  private openedSeq = 0;
  private readonly waiters = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private tail: Promise<unknown> = Promise.resolve();
  /** The running command's cancellation, and whether it has begun to send input. */
  private signal: AbortSignal | undefined;
  private committed = false;
  /** Until when to wait for each popup that the page has asked for and that is not here yet. */
  private popups: number[] = [];

  private constructor(
    readonly id: string,
    readonly targetId: string,
    readonly sessionId: string,
    private readonly transport: Transport,
    counter: RefCounter | undefined,
  ) {
    this.refs = new RefTable(counter);
    this.unsubscribe = transport.onEvent((event) => this.onEvent(event));
    this.network.isMainDocument = (entry) => entry.sessionId === this.sessionId && (!entry.frameId || entry.frameId === this.mainFrameId);
  }

  /** Attaches to a page target and enables the domains the driver relies on. Pages of one session share a ref counter. */
  static async attach(id: string, transport: Transport, target: { targetId: string; sessionId: string }, counter?: RefCounter): Promise<Page> {
    const page = new Page(id, target.targetId, target.sessionId, transport, counter);
    await page.enable(target.sessionId);
    // An agent's tab is seldom the one in front, and Chrome draws a hidden tab hardly ever: mouse input waits seconds for
    // a frame, and input for a cross-site frame goes to the outer page. This makes the tab count as visible and focused.
    await transport.send(target.sessionId, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => undefined);
    const { frameTree } = await transport.send<{ frameTree: { frame: { id: string; url: string; loaderId: string } } }>(
      target.sessionId,
      "Page.getFrameTree",
    );
    page.mainFrameId = frameTree.frame.id;
    page.loaderId = frameTree.frame.loaderId;
    page.url = frameTree.frame.url;
    page.epochCounter = 1;
    page.refs.setEpoch(page.epoch);
    return page;
  }

  /** The current document epoch. Changes on every new main-frame document, not on same-document navigations. */
  get epoch(): string {
    return `${this.id}.${this.epochCounter}`;
  }

  /** The open JavaScript dialog, if any. */
  get dialog(): DialogState | undefined {
    return this.dialogState;
  }

  /** True while the main frame is loading a document. */
  get isLoading(): boolean {
    return this.loading;
  }

  /** Why the page closed, or undefined while it is open. */
  get closed(): string | undefined {
    return this.closedReason;
  }

  /** Sessions of this page: the root first, then every out-of-process iframe. */
  get sessions(): string[] {
    return [this.sessionId, ...this.children.keys()];
  }

  /** Out-of-process frames whose iframe element lives in the given session. */
  childFrames(parentSessionId: string): { sessionId: string; frameId: string }[] {
    return [...this.children.values()]
      .filter((child) => child.parentSessionId === parentSessionId)
      .map(({ sessionId, frameId }) => ({ sessionId, frameId }));
  }

  /**
   * Runs work on this page after what was queued before it, so that two callers never interleave input. Work cancelled
   * through `signal` before its turn does not run. Later it is interrupted with CANCELLED, but only until it commits.
   */
  exclusive<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const result = this.tail.then(async () => {
      this.signal = signal;
      this.committed = false;
      try {
        this.checkCancelled();
        return await work();
      } finally {
        this.signal = undefined;
      }
    });
    this.tail = result.catch(() => undefined);
    return result;
  }

  /**
   * Marks that the running command is about to send input; throws CANCELLED when it was cancelled. From here on a
   * cancellation only shortens the waiting: input that has begun is completed, so that no key or button stays down.
   */
  commit(): void {
    this.checkCancelled();
    this.committed = true;
  }

  /** Throws CANCELLED when the running command was cancelled before it sent any input. */
  checkCancelled(): void {
    if (this.signal?.aborted && !this.committed) throw cancelled();
  }

  /** Waits for a call that has no lasting effect, or until the running command is cancelled. */
  private async interruptible<T>(call: Promise<T>): Promise<T> {
    const signal = this.signal;
    if (!signal || this.committed) return call;
    let stop: () => void = () => undefined;
    const interrupted = new Promise<never>((_, reject) => {
      const onAbort = () => {
        if (!this.committed) reject(cancelled());
      };
      signal.addEventListener("abort", onAbort);
      stop = () => signal.removeEventListener("abort", onAbort);
      if (signal.aborted) onAbort();
    });
    try {
      return await Promise.race([call, interrupted]);
    } finally {
      stop();
    }
  }

  /** Marks the page closed and stops listening. Called by the session when the tab goes away. */
  markClosed(reason: string): void {
    if (this.closedReason) return;
    this.closedReason = reason;
    this.unsubscribe();
    for (const session of this.children.keys()) this.network.dropSession(session);
    this.network.dropSession(this.sessionId);
    this.notify();
  }

  /** Records a page this page opened, for the effects of the running action. */
  recordOpened(page: Page): void {
    this.openedLog.push({ seq: ++this.openedSeq, page });
    this.popups.shift();
    this.notify();
  }

  /** Mark for opened pages; see openedSince. */
  openedMark(): number {
    return this.openedSeq;
  }

  /** Pages opened after a mark. */
  openedSince(mark: number): Page[] {
    return this.openedLog.filter((record) => record.seq > mark).map((record) => record.page);
  }

  /** The caller-facing state. Reads the title from the page. */
  async state(): Promise<PageState> {
    let title = "";
    if (!this.closedReason && !this.dialogState) {
      const params = { expression: "document.title", returnByValue: true };
      const read = await this.send<EvalResult>(this.sessionId, "Runtime.evaluate", params, TITLE_MS).catch(() => undefined);
      title = String(read?.result.value ?? "");
    }
    return { pageId: this.id, url: this.url, title, epoch: this.epoch };
  }

  /** Sends a command on one of this page's sessions; a closed page throws PAGE_CLOSED. */
  async send<T = unknown>(sessionId: string, method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    if (this.closedReason)
      throw new PureBrowserError("PAGE_CLOSED", `The page closed: ${this.closedReason}.`, { outcome: "not_applied", retrySafety: "safe" });
    this.checkCancelled();
    return this.interruptible(this.transport.send<T>(sessionId, method, params, timeoutMs));
  }

  /**
   * Waits for a command that may open a JavaScript dialog. Chrome answers input and script commands only after the
   * page's handlers return, and a handler that calls alert/confirm/prompt does not return until the dialog closes.
   * So this resolves with undefined as soon as a dialog opens (or the page closes); the command itself completes
   * once the dialog is handled.
   */
  async untilDialog<T>(command: Promise<T>): Promise<T | undefined> {
    let stop: () => void = () => undefined;
    const interrupted = new Promise<undefined>((resolve) => {
      const check = () => {
        if (this.dialogState || this.closedReason) resolve(undefined);
      };
      this.waiters.add(check);
      stop = () => this.waiters.delete(check);
      check();
    });
    try {
      return await Promise.race([command, interrupted]);
    } finally {
      stop();
      command.catch(() => undefined);
    }
  }

  /** Sends an Input.* command on the root session; see untilDialog. */
  async sendInput(method: string, params: Record<string, unknown>): Promise<void> {
    await this.untilDialog(this.send(this.sessionId, method, params));
  }

  /** Evaluates an expression in the main frame and returns its JSON value. Page exceptions throw PAGE_SCRIPT_ERROR. */
  async evaluate(expression: string, options: { awaitPromise?: boolean; userGesture?: boolean; timeoutMs?: number } = {}): Promise<unknown> {
    const params = {
      expression,
      returnByValue: true,
      awaitPromise: options.awaitPromise ?? true,
      userGesture: options.userGesture ?? true,
      replMode: true,
    };
    const read = await this.send<EvalResult>(this.sessionId, "Runtime.evaluate", params, options.timeoutMs ?? SCRIPT_MS);
    if (read.exceptionDetails) throw pageScriptError(describeException(read.exceptionDetails));
    return read.result.value;
  }

  /** Calls a page function, not an async one, with `this` bound to an element. Works while the page is halted. Bracketed [CODE] errors become PureBrowserErrors. */
  async callOn<T = unknown>(element: ElementHandle, functionDeclaration: string, args: unknown[] = []): Promise<T> {
    const objectId = await this.objectId(element);
    const read = await this.send<EvalResult>(element.sessionId, "Runtime.callFunctionOn", {
      objectId,
      functionDeclaration,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
    });
    if (read.exceptionDetails) {
      const message = describeException(read.exceptionDetails);
      const code = BRACKET_CODE.exec(message)?.[1];
      if (code && isDriverCode(code)) throw new PureBrowserError(code, message.replace(BRACKET_CODE, ""));
      throw pageScriptError(message);
    }
    return read.result.value as T;
  }

  /**
   * Resolves a caller target: a ref from a snapshot ("e12", optionally checked against `epoch`), or a CSS selector
   * that must match exactly one element in the main frame.
   */
  async resolve(target: string, epoch?: string): Promise<ElementHandle> {
    if (RefTable.isRef(target)) {
      const resolved = this.refs.resolve(target, epoch);
      await this.objectId(resolved);
      return resolved;
    }
    const read = await this.send<EvalResult>(this.sessionId, "Runtime.evaluate", {
      expression: `(() => { const m = document.querySelectorAll(${JSON.stringify(target)}); return m.length === 1 ? m[0] : m.length; })()`,
      returnByValue: false,
    });
    if (read.exceptionDetails) throw new PureBrowserError("INVALID_INPUT", `"${target}" is neither a ref (e12) nor a valid CSS selector.`);
    if (read.result.type === "number") {
      const count = Number(read.result.value);
      if (count === 0) throw new PureBrowserError("REF_NOT_FOUND", `No element matches ${JSON.stringify(target)}.`);
      throw new PureBrowserError(
        "AMBIGUOUS_TARGET",
        `${count} elements match ${JSON.stringify(target)}. Use a ref from a snapshot, or a narrower selector.`,
      );
    }
    const objectId = read.result.objectId;
    if (!objectId) throw new PureBrowserError("REF_NOT_FOUND", `No element matches ${JSON.stringify(target)}.`);
    return this.handleOf(this.sessionId, objectId);
  }

  /** The element that keys go to, inside iframes and shadow roots too; undefined when nothing has the focus. */
  async focused(): Promise<ElementHandle | undefined> {
    let sessionId = this.sessionId;
    for (;;) {
      const read = await this.send<EvalResult>(sessionId, "Runtime.evaluate", { expression: ACTIVE_ELEMENT, returnByValue: false });
      if (!read.result.objectId) return undefined;
      const handle = await this.handleOf(sessionId, read.result.objectId);
      let inside: string | undefined;
      for (const child of this.childFrames(sessionId)) {
        const owner = await this.send<{ backendNodeId: number }>(sessionId, "DOM.getFrameOwner", { frameId: child.frameId }).catch(() => undefined);
        if (owner?.backendNodeId === handle.backendNodeId) inside = child.sessionId;
      }
      if (inside === undefined) return handle;
      sessionId = inside;
    }
  }

  /** Turns a Runtime object that is a node into a handle, and releases the object. */
  private async handleOf(sessionId: string, objectId: string): Promise<ElementHandle> {
    const { node } = await this.send<{ node: { backendNodeId: number } }>(sessionId, "DOM.describeNode", { objectId });
    await this.send(sessionId, "Runtime.releaseObject", { objectId }).catch(() => undefined);
    return { sessionId, backendNodeId: node.backendNodeId };
  }

  /** A Runtime object id for an element. A node that is gone throws STALE_REF. */
  async objectId(element: ElementHandle): Promise<string> {
    try {
      const { object } = await this.send<{ object: { objectId: string } }>(element.sessionId, "DOM.resolveNode", {
        backendNodeId: element.backendNodeId,
      });
      return object.objectId;
    } catch (error) {
      if (error instanceof TransportError && error.reason === "protocol") {
        throw new PureBrowserError("STALE_REF", "The element is no longer in the document. Take a new snapshot.");
      }
      throw error;
    }
  }

  /**
   * Scrolls an element into view, including the iframes that contain it, so a click point can be computed.
   * Out-of-process frames are scrolled into view in their parent first.
   */
  async scrollIntoView(element: ElementHandle): Promise<void> {
    const child = this.children.get(element.sessionId);
    if (child) {
      const owner = await this.frameOwner(child);
      await this.scrollIntoView(owner);
    }
    await this.send(element.sessionId, "DOM.scrollIntoViewIfNeeded", { backendNodeId: element.backendNodeId }).catch((error: unknown) => {
      if (error instanceof TransportError && error.reason === "protocol")
        throw new PureBrowserError("TARGET_NOT_INTERACTABLE", `The element cannot be scrolled into view: ${error.message}`);
      throw error;
    });
  }

  /** The offset of a session's frame origin in the top-level viewport: zero for the root, summed owners otherwise. */
  async frameOrigin(sessionId: string): Promise<{ x: number; y: number }> {
    const child = this.children.get(sessionId);
    if (!child) return { x: 0, y: 0 };
    const owner = await this.frameOwner(child);
    const parentOrigin = await this.frameOrigin(child.parentSessionId);
    const box = await this.callOn<{ x: number; y: number }>(owner, CONTENT_ORIGIN);
    return { x: parentOrigin.x + box.x, y: parentOrigin.y + box.y };
  }

  /** Navigates the main frame. Resolves when the navigation commits; NAVIGATION_FAILED when it cannot. */
  async navigate(url: string): Promise<void> {
    const result = await this.send<{ errorText?: string; loaderId?: string }>(this.sessionId, "Page.navigate", { url }, NAVIGATE_MS);
    if (result.errorText) throw new PureBrowserError("NAVIGATION_FAILED", `Navigation to ${url} failed: ${result.errorText}.`);
    if (result.loaderId) {
      this.loading = true;
      this.domReady = false;
    }
  }

  /** Accepts or dismisses the open dialog. */
  async handleDialog(accept: boolean, promptText?: string): Promise<void> {
    if (!this.dialogState) throw new PureBrowserError("INVALID_INPUT", "No dialog is open.");
    await this.send(this.sessionId, "Page.handleJavaScriptDialog", { accept, ...(promptText === undefined ? {} : { promptText }) });
  }

  /**
   * Waits until the script that a dialog held has gone on and ended, or until the next dialog, RESUME_MS at most. Until
   * then the page is as silent as one that has nothing to do. It answers no other script before.
   */
  async resumed(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, RESUME_MS);
    });
    // A page that the answer led away from has no answer to give, and nothing to wait for.
    const ended = this.untilDialog(this.evaluate("0", { userGesture: false })).catch(() => undefined);
    await Promise.race([ended, limit]);
    clearTimeout(timer);
  }

  /**
   * Waits until the page is quiet: main document parsed (DOMContentLoaded), and no busy request and no popup on its way for `quietMs`, or until `budgetMs`
   * passes or the command is cancelled. Resolves true when quiet was reached. Driven by page and network events, plus a recheck while busy: a
   * request stops counting when it grows old, and no event says so.
   */
  settle(budgetMs: number, quietMs = 400): Promise<boolean> {
    return new Promise((resolve) => {
      let quietTimer: NodeJS.Timeout | undefined;
      let recheck: NodeJS.Timeout | undefined;
      const signal = this.signal;
      // Input has gone in: listen a moment longer, or the report misses a write that is on its way.
      const onAbort = () => {
        if (!this.committed) return finish(false);
        clearTimeout(budget);
        budget = setTimeout(() => finish(false), Math.min(budgetMs, AFTER_CANCEL_MS));
      };
      const finish = (value: boolean) => {
        signal?.removeEventListener("abort", onAbort);
        clearTimeout(quietTimer);
        clearTimeout(recheck);
        clearTimeout(budget);
        unsubscribeNetwork();
        this.waiters.delete(check);
        resolve(value);
      };
      const check = () => {
        if (this.closedReason || this.dialogState) return finish(true);
        const busy = (this.loading && !this.domReady) || this.network.busy().length > 0 || this.popups.some((until) => until > Date.now());
        clearTimeout(quietTimer);
        clearTimeout(recheck);
        quietTimer = busy ? undefined : setTimeout(() => finish(true), quietMs);
        recheck = busy ? setTimeout(check, 250) : undefined;
      };
      let budget = setTimeout(() => finish(false), budgetMs);
      const unsubscribeNetwork = this.network.onChange(check);
      this.waiters.add(check);
      signal?.addEventListener("abort", onAbort);
      if (signal?.aborted) onAbort();
      else check();
    });
  }

  /** Stops listening. The tab itself is closed by the session. */
  dispose(): void {
    this.unsubscribe();
  }

  private async enable(sessionId: string): Promise<void> {
    await Promise.all([
      this.transport.send(sessionId, "Page.enable"),
      this.transport.send(sessionId, "Network.enable", { maxPostDataSize: 4096 }),
      this.transport.send(sessionId, "DOM.enable"),
      this.transport.send(sessionId, "Accessibility.enable").catch(() => undefined),
    ]);
    await this.transport.send(sessionId, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  }

  private async frameOwner(child: ChildFrame): Promise<ElementHandle> {
    const { backendNodeId } = await this.send<{ backendNodeId: number }>(child.parentSessionId, "DOM.getFrameOwner", { frameId: child.frameId });
    return { sessionId: child.parentSessionId, backendNodeId };
  }

  private ownsSession(sessionId: string): boolean {
    return sessionId === this.sessionId || this.children.has(sessionId);
  }

  /** Copies the response of a finished write (up to 64 KB) before the browser can drop it with its document. */
  private async keepWriteBody(sessionId: string, requestId: string): Promise<void> {
    const entry = this.network.find(requestId);
    if (!entry || entry.sessionId !== sessionId || !isWrite(entry)) return;
    const read = await this.send<{ body: string; base64Encoded: boolean }>(sessionId, "Network.getResponseBody", { requestId }).catch(
      () => undefined,
    );
    if (read && read.body.length <= 65_536) entry.body = { body: read.body, base64: read.base64Encoded };
  }

  private onEvent(event: CdpEvent): void {
    if (!this.ownsSession(event.sessionId)) {
      if (event.method === "Target.detachedFromTarget" && event.sessionId === "") this.onChildDetached(String(event.params.sessionId ?? ""));
      return;
    }
    this.network.observe(event);
    if (event.method === "Network.loadingFinished") void this.keepWriteBody(event.sessionId, String(event.params.requestId ?? ""));
    const params = event.params;
    const root = event.sessionId === this.sessionId;
    switch (event.method) {
      case "Target.attachedToTarget":
        void this.onChildAttached(event.sessionId, params);
        break;
      case "Target.detachedFromTarget":
        this.onChildDetached(String(params.sessionId ?? ""));
        break;
      case "Page.frameNavigated": {
        const frame = params.frame as { id: string; parentId?: string; url: string; loaderId: string };
        if (root && !frame.parentId) {
          this.mainFrameId = frame.id;
          this.url = frame.url;
          if (frame.loaderId !== this.loaderId) {
            this.loaderId = frame.loaderId;
            this.epochCounter++;
            this.refs.setEpoch(this.epoch);
            this.lastSnapshot = undefined;
            this.lastFrames = undefined;
          }
        } else if (!root && !frame.parentId) this.refs.dropSession(event.sessionId);
        break;
      }
      case "Page.windowOpen":
        // Without a user gesture the popup blocker steps in and nothing follows.
        if (params.userGesture === true) this.popups.push(Date.now() + POPUP_MS);
        break;
      case "Page.navigatedWithinDocument":
        if (root && params.frameId === this.mainFrameId) this.url = String(params.url);
        break;
      case "Page.frameStartedLoading":
        if (root && params.frameId === this.mainFrameId) {
          this.loading = true;
          this.domReady = false;
        }
        break;
      case "Page.domContentEventFired":
        if (root) this.domReady = true;
        break;
      case "Page.frameStoppedLoading":
        if (root && params.frameId === this.mainFrameId) this.loading = false;
        break;
      case "Page.javascriptDialogOpening":
        if (root) this.dialogState = { type: params.type as DialogState["type"], message: String(params.message ?? "") };
        break;
      case "Page.javascriptDialogClosed":
        if (root) this.dialogState = undefined;
        break;
      default:
        break;
    }
    this.notify();
  }

  private async onChildAttached(parentSessionId: string, params: Record<string, unknown>): Promise<void> {
    const sessionId = String(params.sessionId);
    const info = params.targetInfo as { targetId: string; type: string };
    try {
      if (info.type === "iframe") {
        this.children.set(sessionId, { sessionId, parentSessionId, frameId: info.targetId });
        await this.enable(sessionId);
      }
      await this.transport.send(sessionId, "Runtime.runIfWaitingForDebugger");
    } catch {
      // The frame went away while it was being set up; its detach event cleans up.
    }
  }

  private onChildDetached(sessionId: string): void {
    if (!this.children.delete(sessionId)) return;
    this.network.dropSession(sessionId);
  }

  private notify(): void {
    for (const waiter of [...this.waiters]) waiter();
  }
}

/** The top-left of an iframe element's content box, in the coordinates of the document that holds it. */
const CONTENT_ORIGIN = `function () {
  const rect = this.getBoundingClientRect(), style = this.ownerDocument.defaultView.getComputedStyle(this);
  let x = rect.left + this.clientLeft + parseFloat(style.paddingLeft), y = rect.top + this.clientTop + parseFloat(style.paddingTop);
  let w = this.ownerDocument.defaultView;
  while (w !== w.top) {
    let fe = null; try { fe = w.frameElement; } catch {}
    if (!fe) break;
    const r = fe.getBoundingClientRect(), s = w.parent.getComputedStyle(fe);
    x += r.left + fe.clientLeft + parseFloat(s.paddingLeft); y += r.top + fe.clientTop + parseFloat(s.paddingTop);
    w = w.parent;
  }
  return { x, y };
}`;

const DRIVER_CODES = new Set(["TARGET_NOT_INTERACTABLE", "TARGET_BLOCKED", "TARGET_NOT_EDITABLE", "OPTION_NOT_FOUND"]);

function isDriverCode(code: string): code is "TARGET_NOT_INTERACTABLE" | "TARGET_BLOCKED" | "TARGET_NOT_EDITABLE" | "OPTION_NOT_FOUND" {
  return DRIVER_CODES.has(code);
}

function describeException(details: NonNullable<EvalResult["exceptionDetails"]>): string {
  const described = details.exception?.description ?? (details.exception?.value === undefined ? undefined : String(details.exception.value));
  const text = described ?? details.text;
  // "Error: [CODE] message\n    at ..." -> "[CODE] message"
  return (
    text
      .replace(/^Uncaught\s+/, "")
      .replace(/^\w*Error:\s*/, "")
      .split("\n")[0] ?? text
  );
}

/** A page's exception for the caller, quoted: the page chose the words. */
function pageScriptError(message: string): PureBrowserError {
  return new PureBrowserError("PAGE_SCRIPT_ERROR", `The page's JavaScript threw ${JSON.stringify(message)}.`);
}
