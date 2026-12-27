// Watches what the user does in one page and says what it was done to: the page side halts at a click or an Enter, and the
// accessibility tree is read while everything is still as the user saw it. Nothing is sent to the page and nothing is
// recorded here; whoever asked for the watching gets each thing as it happens.
import type { Browser } from "./browser.js";
import { type Description, describe, read } from "./elements.js";
import type { DialogState, Page } from "./page.js";
import type { CdpEvent } from "./transport/transport.js";
import { type HeardKind, watchScript } from "./watchscript.js";

/** Something that the user did in a page, or that came of it. */
export interface Heard {
  /**
   * `dialog`: they answered one. `open`: they went to an address with the browser's own controls. `loaded`: what they did
   * before led to a new document. `elsewhere`: they did something in a document of another origin, `value`. `lost`: they did
   * something that cannot be repeated, and `value` says what. The rest are the actions of these names.
   */
  kind: Exclude<HeardKind, "maybe" | "confirmed"> | "dialog" | "open" | "loaded";
  element?: Description;
  /** The text, option, keys or address; `accept` or `dismiss`. For a text absent when it may not be read. */
  value?: string;
  dialog?: { type: string; message: string; answer?: string };
  /** Where the requests of the page begin that came after it; see NetworkLog.since. */
  mark: number;
}

/** What to watch for. */
export interface WatchOptions {
  /** Only documents of this origin are heard. */
  origin: string;
  /** Whether the text of a field may be read. A field that says itself that it is secret is never read. */
  mayRead(element: Description): boolean;
  hear(heard: Heard): void;
}

/** The page stands still while it is read, so this must have an end. */
const HALT_MS = 3000;

interface Paused {
  callFrames: { callFrameId: string; location: { scriptId: string } }[];
}

/** Starts to watch a page and the frames in it. Gives the function that ends it. */
export async function watch(browser: Browser, page: Page, options: WatchOptions): Promise<() => void> {
  const watcher = new Watcher(browser, page, options);
  await watcher.start();
  return () => watcher.stop();
}

/** Draws a red frame around the page, the sign that it is watched. The page cannot see it. A new document needs it anew. */
export async function outline(page: Page): Promise<void> {
  const send = (method: string, params?: Record<string, unknown>) => page.send(page.sessionId, method, params);
  await send("Overlay.enable");
  const { cssVisualViewport: view } = (await send("Page.getLayoutMetrics")) as { cssVisualViewport: { clientWidth: number; clientHeight: number } };
  const box = { x: 2, y: 2, width: view.clientWidth - 4, height: view.clientHeight - 4 };
  await send("Overlay.highlightRect", { ...box, color: { r: 0, g: 0, b: 0, a: 0 }, outlineColor: { r: 220, g: 0, b: 0, a: 1 } });
}

class Watcher {
  /** The page side is known by a name that no page can guess, and by its isolated world. */
  private readonly script = `webhand-${crypto.randomUUID()}.js`;
  private readonly own = new Set<string>();
  private stopListening: () => void = () => undefined;
  private tail: Promise<unknown> = Promise.resolve();
  /** An Enter that is a step only if the page takes it. */
  private maybe: Heard | undefined;
  private dialog: DialogState | undefined;
  /** The page itself asked for the navigation that comes next. */
  private asked = false;
  private loaderId = "";
  private frameId = "";

  constructor(
    private readonly browser: Browser,
    private readonly page: Page,
    private readonly options: WatchOptions,
  ) {
    // The first document of a new tab is what opened the tab.
    this.asked = page.url === "" || page.url === "about:blank";
  }

  async start(): Promise<void> {
    const { frameTree } = await this.page.send<{ frameTree: { frame: { id: string; loaderId: string } } }>(this.page.sessionId, "Page.getFrameTree");
    ({ id: this.frameId, loaderId: this.loaderId } = frameTree.frame);
    this.stopListening = this.browser.transport.onEvent((event) => this.onEvent(event));
    await Promise.all(this.page.sessions.map((sessionId) => this.install(sessionId)));
  }

  /** Without the debugger the page side halts nothing any more. */
  stop(): void {
    this.stopListening();
    for (const sessionId of this.page.sessions) this.browser.transport.send(sessionId, "Debugger.disable").catch(() => undefined);
  }

  /** The debugger comes first, or the script would not halt. */
  private async install(sessionId: string): Promise<void> {
    const source = watchScript(this.options.origin, this.script);
    const { transport } = this.browser;
    await Promise.all([
      transport.send(sessionId, "Debugger.enable"),
      transport.send(sessionId, "Page.addScriptToEvaluateOnNewDocument", { source, worldName: "webhand", runImmediately: true }),
    ]);
  }

  private onEvent({ sessionId, method, params }: CdpEvent): void {
    if (!this.page.sessions.includes(sessionId)) return;
    const { hear } = this.options;
    const mark = this.page.network.mark();
    const root = sessionId === this.page.sessionId;
    switch (method) {
      case "Target.attachedToTarget":
        // Sent before the page lets the frame run, so nothing in it is missed.
        if ((params.targetInfo as { type: string }).type === "iframe") this.install(String(params.sessionId)).catch(() => undefined);
        break;
      case "Debugger.scriptParsed":
        if (params.url === this.script && (params.executionContextAuxData as { type?: string } | undefined)?.type === "isolated")
          this.own.add(`${sessionId} ${params.scriptId}`);
        break;
      case "Debugger.paused": {
        const [frame] = (params as unknown as Paused).callFrames;
        if (frame && this.own.has(`${sessionId} ${frame.location.scriptId}`))
          this.tail = this.tail.then(() => this.halted(sessionId, frame.callFrameId));
        else void this.resume(sessionId); // A `debugger` of the page's own.
        break;
      }
      case "Page.javascriptDialogOpening":
        if (root) this.dialog = { type: params.type as DialogState["type"], message: String(params.message ?? "") };
        break;
      case "Page.javascriptDialogClosed": {
        const { dialog } = this;
        this.dialog = undefined;
        if (!root || !dialog) break;
        const accepted = params.result === true;
        const answer = accepted && dialog.type === "prompt" ? { answer: String(params.userInput ?? "") } : {};
        // What led to the dialog may still be in the queue.
        this.tail = this.tail.then(() => hear({ kind: "dialog", value: accepted ? "accept" : "dismiss", dialog: { ...dialog, ...answer }, mark }));
        break;
      }
      case "Page.frameRequestedNavigation":
        if (root && params.frameId === this.frameId && params.disposition === "currentTab") this.asked = true;
        break;
      case "Page.frameNavigated": {
        const frame = params.frame as { id: string; parentId?: string; url: string; loaderId: string };
        if (!root || frame.parentId || frame.loaderId === this.loaderId) break;
        ({ id: this.frameId, loaderId: this.loaderId } = frame);
        const { asked } = this;
        this.asked = false;
        this.tail = this.tail.then(() => hear(asked ? { kind: "loaded", mark } : { kind: "open", value: frame.url, mark }));
        break;
      }
      default:
    }
  }

  private async resume(sessionId: string): Promise<void> {
    await this.browser.transport.send(sessionId, "Debugger.resume").catch(() => undefined);
  }

  /** Reads what was halted at, and lets the page go on whatever comes of that. */
  private async halted(sessionId: string, callFrameId: string): Promise<void> {
    const mark = this.page.network.mark();
    let goOn: () => void = () => undefined;
    const late = new Promise<"late">((resolve) => {
      const timer = setTimeout(() => resolve("late"), HALT_MS);
      goOn = () => clearTimeout(timer);
    });
    const what = await Promise.race([this.understand(sessionId, callFrameId, mark).catch(() => "late" as const), late]);
    goOn();
    await this.resume(sessionId);
    if (what === "late") this.options.hear({ kind: "lost", value: "something that could not be read in time", mark });
    else if (what) this.options.hear(what);
  }

  private async understand(sessionId: string, callFrameId: string, mark: number): Promise<Heard | undefined> {
    const evaluate = async (expression: string, returnByValue = true) => {
      const params = { callFrameId, expression, returnByValue };
      const { result } = await this.page.send<{ result: { value?: unknown; objectId?: string } }>(sessionId, "Debugger.evaluateOnCallFrame", params);
      return result;
    };
    const text = async () => String((await evaluate("value && value()")).value ?? "");
    const kind = (await evaluate("kind")).value as HeardKind;
    if (kind === "confirmed") return this.maybe;
    if (kind === "lost" || kind === "elsewhere") return { kind, value: await text(), mark };
    const { objectId } = await evaluate("target", false);
    let element: Description | undefined;
    if (objectId) {
      const { node } = await this.page.send<{ node: { backendNodeId: number } }>(sessionId, "DOM.describeNode", { objectId });
      const handle = { sessionId, backendNodeId: node.backendNodeId };
      element = await describe(this.page, handle, await read(this.page));
    }
    const readable =
      kind === "select" || kind === "press" || kind === "maybe" || (kind === "text" && !!element && !element.secret && this.options.mayRead(element));
    const heard: Heard = {
      kind: kind === "maybe" ? "press" : kind,
      ...(element ? { element } : {}),
      ...(readable ? { value: await text() } : {}),
      mark,
    };
    if (kind !== "maybe") return heard;
    this.maybe = heard;
    return undefined;
  }
}
