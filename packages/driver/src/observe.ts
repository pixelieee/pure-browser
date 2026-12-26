// Observations: reading a page without changing it. Snapshot (accessibility tree with refs, across iframes and
// out-of-process frames), text, screenshot, waits and the network log.
import { setTimeout as delay } from "node:timers/promises";
import type { PageState } from "@webhand/protocol";
import { WebhandError } from "./errors.js";
import { type NetworkEntry, isWrite } from "./network.js";
import type { Page } from "./page.js";
import { INNER_TEXT } from "./pagescripts.js";
import { type AXNode, diffLines, renderAXTree } from "./snapshot.js";

/** Options for snapshot. */
export interface SnapshotArgs {
  /** Line budget. Default 500. */
  maxLines?: number;
  /** Return only the lines that changed since the previous snapshot of this document. */
  diff?: boolean;
  /** Return only lines that contain this text (case-insensitive), with no tree around them. */
  find?: string;
  /** Return only lines with a ref: the things that can be acted on. */
  interactive?: boolean;
}

/** A snapshot: page state and rendered lines. */
export interface SnapshotResult {
  page: PageState;
  lines: string[];
  /** Present with `diff`: changed lines, "+" added and "-" removed. Undefined when there was no earlier snapshot. */
  changes?: string[];
}

interface FrameTree {
  frame: { id: string; url: string };
  childFrames?: FrameTree[];
}

const MAX_FRAME_DEPTH = 6;

/**
 * Renders the frames of one session: the session's main frame (or a same-process subframe), every same-process
 * subframe inside it, and every out-of-process frame whose iframe element lives in this session.
 */
async function sessionLines(page: Page, sessionId: string, maxLines: number, depth: number): Promise<string[]> {
  // Out-of-process frames hosted by this session, keyed by their iframe element. Chrome does not list them in the
  // session's own frame tree, so they come from the page's child sessions.
  const outOfProcess = new Map<number, string[]>();
  if (depth < MAX_FRAME_DEPTH) {
    for (const child of page.childFrames(sessionId)) {
      try {
        const { backendNodeId } = await page.send<{ backendNodeId: number }>(sessionId, "DOM.getFrameOwner", { frameId: child.frameId });
        outOfProcess.set(backendNodeId, await sessionLines(page, child.sessionId, maxLines, depth + 1));
      } catch {
        // A frame that is gone or not yet loaded is shown without content.
      }
    }
  }
  const { frameTree } = await page.send<{ frameTree: FrameTree }>(sessionId, "Page.getFrameTree");
  return frameLines(page, sessionId, frameTree, true, maxLines, depth, outOfProcess);
}

/** Renders one same-process frame and, recursively, the same-process frames inside it. */
async function frameLines(
  page: Page,
  sessionId: string,
  tree: FrameTree,
  isMain: boolean,
  maxLines: number,
  depth: number,
  outOfProcess: Map<number, string[]>,
): Promise<string[]> {
  const { nodes } = await page.send<{ nodes: AXNode[] }>(sessionId, "Accessibility.getFullAXTree", isMain ? {} : { frameId: tree.frame.id });
  const frames = new Map(outOfProcess);
  if (depth < MAX_FRAME_DEPTH) {
    for (const child of tree.childFrames ?? []) {
      try {
        const { backendNodeId } = await page.send<{ backendNodeId: number }>(sessionId, "DOM.getFrameOwner", { frameId: child.frame.id });
        frames.set(backendNodeId, await frameLines(page, sessionId, child, false, maxLines, depth + 1, outOfProcess));
      } catch {
        // As above.
      }
    }
  }
  return renderAXTree(nodes, { maxLines, refFor: (backendNodeId) => page.refs.refFor(sessionId, backendNodeId), frames });
}

/** Takes an accessibility snapshot of the page. Interactive elements carry refs valid for this document epoch. */
export async function snapshot(page: Page, args: SnapshotArgs = {}): Promise<SnapshotResult> {
  if (page.dialog) {
    throw new WebhandError(
      "DIALOG_OPEN",
      `A ${page.dialog.type} dialog is open: ${JSON.stringify(page.dialog.message)}. Accept or dismiss it first.`,
    );
  }
  const maxLines = args.maxLines ?? 500;
  page.refs.setEpoch(page.epoch);
  if (args.find !== undefined || args.interactive) {
    if (args.diff) throw new WebhandError("INVALID_INPUT", "--diff cannot be combined with --find or --interactive.");
    // A filtered view: rendered whole, then filtered. It is not kept as the snapshot later diffs compare against.
    const needle = args.find?.toLowerCase();
    const all = await sessionLines(page, page.sessionId, FILTER_LINES, 0);
    const picked = all
      .filter((line) => !line.startsWith("- … "))
      .filter((line) => (!args.interactive || line.includes("[ref=")) && (needle === undefined || line.toLowerCase().includes(needle)))
      .map((line) => line.trimStart());
    const lines = picked.length > maxLines ? [...picked.slice(0, maxLines), `- … ${picked.length - maxLines} more matching lines`] : picked;
    return { page: await page.state(), lines: lines.length ? lines : ["- (no matching lines)"] };
  }
  const lines = await sessionLines(page, page.sessionId, maxLines, 0);
  const trimmed = lines.length > maxLines + 1 ? [...lines.slice(0, maxLines), `- … ${lines.length - maxLines} more lines`] : lines;
  const previous = page.lastSnapshot;
  page.lastSnapshot = trimmed;
  const result: SnapshotResult = { page: await page.state(), lines: trimmed };
  if (args.diff && previous) result.changes = diffLines(previous, trimmed);
  return result;
}

/** How much of the page a filtered snapshot searches. */
const FILTER_LINES = 20_000;

/** Formats a snapshot as the text a model reads. `mark` wraps the part that the page wrote. */
export function formatSnapshot(result: SnapshotResult, mark: (text: string) => string = (text) => text): string {
  const header = `page ${result.page.pageId} epoch=${result.page.epoch} url=${result.page.url} title=${JSON.stringify(result.page.title)}`;
  const lines = result.changes ?? result.lines;
  const about = result.changes ? [lines.length ? "changes since the last snapshot:" : "no changes since the last snapshot"] : [];
  return [header, ...about, ...(lines.length ? [mark(lines.join("\n"))] : [])].join("\n");
}

/** The visible text of the page or of one element, whitespace collapsed, cut at maxChars (default 20000). */
export async function text(page: Page, args: { target?: string; epoch?: string; maxChars?: number } = {}): Promise<string> {
  const raw = args.target
    ? await page.callOn<string>(await page.resolve(args.target, args.epoch), INNER_TEXT)
    : String(await page.evaluate("document.body ? document.body.innerText : ''", { userGesture: false }));
  const collapsed = raw
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  const max = args.maxChars ?? 20_000;
  return collapsed.length > max ? `${collapsed.slice(0, max)}\n… ${collapsed.length - max} more characters` : collapsed;
}

/** A screenshot as base64. */
export interface ScreenshotResult {
  data: string;
  mime: "image/png" | "image/jpeg";
}

/** Captures the viewport, the full page, or one element. */
export async function screenshot(
  page: Page,
  args: { target?: string; epoch?: string; fullPage?: boolean; format?: "png" | "jpeg" } = {},
): Promise<ScreenshotResult> {
  const format = args.format ?? "png";
  const params: Record<string, unknown> = { format, ...(format === "jpeg" ? { quality: 80 } : {}) };
  if (args.target) {
    const element = await page.resolve(args.target, args.epoch);
    await page.scrollIntoView(element);
    const rect = await page.callOn<{ x: number; y: number; width: number; height: number }>(
      element,
      "function () { const r = this.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; }",
    );
    const origin = await page.frameOrigin(element.sessionId);
    const metrics = await page.send<{ cssVisualViewport: { pageX: number; pageY: number } }>(page.sessionId, "Page.getLayoutMetrics");
    if (rect.width < 1 || rect.height < 1) throw new WebhandError("TARGET_NOT_INTERACTABLE", "The element has no visible area.");
    params.clip = {
      x: rect.x + origin.x + metrics.cssVisualViewport.pageX,
      y: rect.y + origin.y + metrics.cssVisualViewport.pageY,
      width: rect.width,
      height: rect.height,
      scale: 1,
    };
    params.captureBeyondViewport = true;
  } else if (args.fullPage) {
    params.captureBeyondViewport = true;
    const metrics = await page.send<{ cssContentSize: { width: number; height: number } }>(page.sessionId, "Page.getLayoutMetrics");
    params.clip = { x: 0, y: 0, width: metrics.cssContentSize.width, height: Math.min(metrics.cssContentSize.height, 16_000), scale: 1 };
  }
  const { data } = await page.send<{ data: string }>(page.sessionId, "Page.captureScreenshot", params);
  return { data, mime: format === "png" ? "image/png" : "image/jpeg" };
}

/** What to wait for. Exactly one condition is required. */
export interface WaitArgs {
  /** Text that must appear in the page. */
  text?: string;
  /** Text that must disappear. */
  textGone?: string;
  /** A CSS selector that must match a visible element. */
  selector?: string;
  /** A substring the URL must contain. */
  url?: string;
  /** Wait for network quiet. */
  idle?: boolean;
  /** Default 10000 ms. */
  timeoutMs?: number;
}

/** Waits for a condition; throws TIMEOUT when it does not hold in time. Returns the page state when it holds. */
export async function wait(page: Page, args: WaitArgs): Promise<PageState> {
  const conditions = [args.text, args.textGone, args.selector, args.url, args.idle || undefined].filter((value) => value !== undefined);
  if (conditions.length !== 1) throw new WebhandError("INVALID_INPUT", "Give exactly one of --text, --gone, --selector, --url or --idle.");
  const timeoutMs = args.timeoutMs ?? 10_000;
  if (args.idle) {
    const idle = await page.settle(timeoutMs);
    page.checkCancelled();
    if (!idle)
      throw new WebhandError("TIMEOUT", `The page did not become idle within ${timeoutMs} ms.`, {
        detail: {
          busy: page.network
            .busy()
            .map((entry) => entry.url)
            .slice(0, 10),
        },
      });
    return page.state();
  }
  let probe: string;
  if (args.text !== undefined) probe = `!!document.body && document.body.innerText.includes(${JSON.stringify(args.text)})`;
  else if (args.textGone !== undefined) probe = `!document.body || !document.body.innerText.includes(${JSON.stringify(args.textGone)})`;
  else if (args.selector !== undefined)
    probe = `(() => { const el = document.querySelector(${JSON.stringify(args.selector)}); return !!el && el.getClientRects().length > 0; })()`;
  else probe = `location.href.includes(${JSON.stringify(args.url)})`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (page.closed) throw new WebhandError("PAGE_CLOSED", `The page closed: ${page.closed}.`);
    if (page.dialog) throw new WebhandError("DIALOG_OPEN", `A ${page.dialog.type} dialog is open: ${JSON.stringify(page.dialog.message)}.`);
    const holds = await page.evaluate(probe, { userGesture: false, timeoutMs: Math.max(1, deadline - Date.now()) }).catch((error: unknown) => {
      if (error instanceof WebhandError && error.code === "PAGE_SCRIPT_ERROR" && args.selector !== undefined)
        throw new WebhandError("INVALID_INPUT", `Invalid selector ${JSON.stringify(args.selector)}.`);
      return false; // The document is being replaced, or a script holds it; try again while there is time.
    });
    page.checkCancelled();
    if (holds === true) return page.state();
    const left = deadline - Date.now();
    if (left <= 0) throw new WebhandError("TIMEOUT", `The condition did not hold within ${timeoutMs} ms.`);
    // Page content changes without an event the driver sees, so poll; 150 ms keeps a wait cheap and prompt.
    await delay(Math.min(150, left));
  }
}

/** A network entry as listed to callers. */
export interface NetworkListItem {
  id: string;
  method: string;
  url: string;
  type: string;
  state: NetworkEntry["state"];
  status?: number;
  write: boolean;
}

/** Recent requests of the page. */
export function network(page: Page, args: { writes?: boolean; filter?: string; limit?: number } = {}): NetworkListItem[] {
  return page.network.list(args).map((entry) => ({
    id: entry.requestId,
    method: entry.method,
    url: entry.url,
    type: entry.type,
    state: entry.state,
    ...(entry.status === undefined ? {} : { status: entry.status }),
    write: isWrite(entry),
  }));
}

/** The response body of a finished request, cut at maxChars (default 50000). Binary bodies are summarized. */
export async function responseBody(
  page: Page,
  args: { id: string; maxChars?: number },
): Promise<{ body: string; truncated: boolean; base64: boolean }> {
  const entry = page.network.find(args.id);
  if (!entry) throw new WebhandError("INVALID_INPUT", `No request ${args.id} in this page's log. List requests with \`network\`.`);
  if (entry.state !== "finished")
    throw new WebhandError("INVALID_INPUT", `Request ${args.id} is ${entry.state}; only finished requests have a body.`);
  const read = entry.body
    ? { body: entry.body.body, base64Encoded: entry.body.base64 }
    : await page
        .send<{ body: string; base64Encoded: boolean }>(entry.sessionId, "Network.getResponseBody", { requestId: entry.requestId })
        .catch(() => {
          throw new WebhandError("INVALID_INPUT", `The browser no longer holds the body of request ${args.id}.`);
        });
  if (read.base64Encoded) return { body: `<binary, ${Math.round((read.body.length * 3) / 4)} bytes>`, truncated: false, base64: true };
  const max = args.maxChars ?? 50_000;
  return { body: read.body.slice(0, max), truncated: read.body.length > max, base64: false };
}
