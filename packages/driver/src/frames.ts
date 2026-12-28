// Reads the accessibility trees of a page: one for each frame, nested the way the frames are. Everything that needs to
// know what is on a page (snapshots, finding an element again) starts from this one reading.
import type { Page } from "./page.js";
import type { AXNode } from "./snapshot.js";

/** The accessibility tree of one frame, and of the frames inside it. */
export interface FrameNodes {
  sessionId: string;
  /** The origin of the frame's document. A frame without an address of its own has its parent's. */
  origin: string;
  nodes: AXNode[];
  /** The frames that iframe elements of this one hold, by the backend node id of the element. */
  frames: Map<number, FrameNodes>;
}

interface FrameTree {
  frame: { id: string; url: string };
  childFrames?: FrameTree[];
}

const MAX_FRAME_DEPTH = 6;

/** Reads every frame of the page. One that is gone or not loaded yet is left out. */
export function readFrames(page: Page): Promise<FrameNodes> {
  return readSession(page, page.sessionId, "null", 0);
}

/** The origin of an address, or `parent` when it has none of its own (about:blank, srcdoc). */
function originOf(url: string, parent: string): string {
  if (/^about:/.test(url)) return parent;
  try {
    return new URL(url).origin;
  } catch {
    return parent;
  }
}

/**
 * Reads the frames of one session: its main frame, every same-process frame inside that, and every out-of-process frame
 * whose iframe element lives in this session.
 */
async function readSession(page: Page, sessionId: string, parent: string, depth: number): Promise<FrameNodes> {
  // Chrome does not list out-of-process frames in the session's own frame tree, so they come from the page's child sessions.
  const outOfProcess = new Map<number, FrameNodes>();
  if (depth < MAX_FRAME_DEPTH) {
    for (const child of page.childFrames(sessionId)) {
      try {
        const { backendNodeId } = await page.send<{ backendNodeId: number }>(sessionId, "DOM.getFrameOwner", { frameId: child.frameId });
        outOfProcess.set(backendNodeId, await readSession(page, child.sessionId, parent, depth + 1));
      } catch {
        // A frame that is gone or not yet loaded is shown without content.
      }
    }
  }
  const { frameTree } = await page.send<{ frameTree: FrameTree }>(sessionId, "Page.getFrameTree");
  return readFrame(page, sessionId, frameTree, true, parent, depth, outOfProcess);
}

/** Reads one same-process frame and, recursively, the same-process frames inside it. */
async function readFrame(
  page: Page,
  sessionId: string,
  tree: FrameTree,
  isMain: boolean,
  parent: string,
  depth: number,
  outOfProcess: Map<number, FrameNodes>,
): Promise<FrameNodes> {
  const origin = originOf(tree.frame.url, parent);
  const { nodes } = await page.send<{ nodes: AXNode[] }>(sessionId, "Accessibility.getFullAXTree", isMain ? {} : { frameId: tree.frame.id });
  const elements = new Set(nodes.map((node) => node.backendDOMNodeId));
  const frames = new Map([...outOfProcess].filter(([element]) => elements.has(element)));
  if (depth < MAX_FRAME_DEPTH) {
    for (const child of tree.childFrames ?? []) {
      try {
        const { backendNodeId } = await page.send<{ backendNodeId: number }>(sessionId, "DOM.getFrameOwner", { frameId: child.frame.id });
        frames.set(backendNodeId, await readFrame(page, sessionId, child, false, origin, depth + 1, outOfProcess));
      } catch {
        // As above.
      }
    }
  }
  return { sessionId, origin, nodes, frames };
}
