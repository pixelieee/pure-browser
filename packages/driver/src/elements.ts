// What can be acted on in a page, described by what it is and what is around it, so that it can be found again in another
// document or another run. A ref names one node of one document; this describes the element behind it. No position is used.
import { type FrameNodes, readFrames } from "./frames.js";
import type { ElementHandle, Page } from "./page.js";
import { IDENTITY } from "./pagescripts.js";
import { type AXNode, isActionable, readNode } from "./snapshot.js";

/** An element that can be acted on, as one reading of the page had it. */
export interface PageElement extends ElementHandle {
  role: string;
  /** The accessible name; empty when it has none. */
  name: string;
  /** Names of the forms, dialogs, regions and frames that it is in, outermost first. */
  path: string[];
  /** The origin of the document that it is in, which is another one than the page's in a frame from elsewhere. */
  origin: string;
  disabled: boolean;
}

/** A text beside an element, and where: in its list item, row or article, in the smallest part with other text, or the heading above. */
export interface Beside {
  where: "listitem" | "row" | "article" | "treeitem" | "part" | "heading";
  text: string;
}

/** What an element's own attributes say about it. */
export interface Identity {
  /** Its test id or id, with the attribute's name: `data-testid=save`. */
  id?: string;
  /** It takes a password, a one-time code or a payment card. */
  secret: boolean;
}

/** Parts whose names say where in a page something is. */
const PARTS = new Set(
  "form dialog alertdialog region group radiogroup navigation main complementary banner contentinfo search tabpanel toolbar menu listbox list table grid tree figure Iframe".split(
    " ",
  ),
);
const ITEMS = new Set(["listitem", "row", "article", "treeitem"]);
/** Their text is what somebody filled in, not what the page calls them. */
const FIELDS = new Set(["textbox", "searchbox", "combobox", "spinbutton", "listbox"]);

interface Placed {
  frame: FrameNodes;
  node: AXNode;
}

/** Everything that could be acted on when the page was read. */
export class PageReading {
  /** In document order; the elements of a frame stand where the frame does. */
  readonly elements: PageElement[] = [];
  private readonly placed = new Map<PageElement, Placed>();
  private readonly headings = new Map<PageElement, string>();
  private readonly byId = new Map<FrameNodes, Map<string, AXNode>>();

  constructor(root: FrameNodes) {
    this.walkFrame(root, []);
  }

  /** The element with this node, if it can be acted on. */
  at({ sessionId, backendNodeId }: ElementHandle): PageElement | undefined {
    return this.elements.find((element) => element.backendNodeId === backendNodeId && element.sessionId === sessionId);
  }

  /** The elements with a role and name in documents of one origin. */
  alike(role: string, name: string, origin: string): PageElement[] {
    return this.elements.filter((element) => element.role === role && element.name === name && element.origin === origin);
  }

  /** The texts beside an element, without its own. */
  beside(element: PageElement): Beside[] {
    const { frame, node } = this.placed.get(element) as Placed;
    const out: Beside[] = [];
    let part = false;
    for (const around of this.above(frame, node)) {
      const { role } = readNode(around);
      if (part && !ITEMS.has(role)) continue;
      const texts = this.texts(frame, around, node).filter((text) => text !== element.name);
      if (!texts.length) continue;
      if (!part) out.push(...texts.map((text) => ({ where: "part" as const, text })));
      part = true;
      if (!ITEMS.has(role)) continue;
      out.unshift(...texts.map((text) => ({ where: role as Beside["where"], text })));
      break;
    }
    const heading = this.headings.get(element);
    if (heading) out.push({ where: "heading", text: heading });
    return out;
  }

  /** What the dialog around an element says, or undefined when it is in none. */
  dialog(element: PageElement): string | undefined {
    const { frame, node } = this.placed.get(element) as Placed;
    for (const around of this.above(frame, node)) {
      const { role, name } = readNode(around);
      if (role === "dialog" || role === "alertdialog") return [name, ...this.texts(frame, around, node)].join(" ").slice(0, 500);
    }
    return undefined;
  }

  private walkFrame(frame: FrameNodes, path: string[]): void {
    const byId = new Map(frame.nodes.map((node) => [node.nodeId, node]));
    this.byId.set(frame, byId);
    let heading = "";
    const walk = (node: AXNode, path: string[]): void => {
      const { role, name, prop } = readNode(node);
      const inner = !node.ignored && PARTS.has(role) && name ? [...path, name] : path;
      if (role === "heading" && name) heading = name;
      if (isActionable(node)) {
        const element: PageElement = {
          sessionId: frame.sessionId,
          backendNodeId: node.backendDOMNodeId as number,
          role,
          name,
          path,
          origin: frame.origin,
          disabled: prop("disabled") === true,
        };
        this.elements.push(element);
        this.placed.set(element, { frame, node });
        if (heading) this.headings.set(element, heading);
      }
      const held = node.backendDOMNodeId === undefined ? undefined : frame.frames.get(node.backendDOMNodeId);
      if (held) this.walkFrame(held, inner);
      for (const id of node.childIds ?? []) {
        const child = byId.get(id);
        if (child) walk(child, inner);
      }
    };
    const root = frame.nodes.find((node) => !node.parentId);
    if (root) walk(root, path);
  }

  /** The nodes that a node is in, innermost first. */
  private above(frame: FrameNodes, node: AXNode): AXNode[] {
    const parent = node.parentId === undefined ? undefined : this.byId.get(frame)?.get(node.parentId);
    return parent ? [parent, ...this.above(frame, parent)] : [];
  }

  /** The texts and picture names in a part of the page, in order, leaving out one element and what fields hold. */
  private texts(frame: FrameNodes, around: AXNode, without: AXNode): string[] {
    const out: string[] = [];
    const walk = (node: AXNode): void => {
      if (node === without) return;
      const { role, name } = readNode(node);
      if (role === "StaticText" || role === "image" || role === "img") {
        if (name) out.push(name);
        return;
      }
      if (FIELDS.has(role)) return;
      for (const id of node.childIds ?? []) {
        const child = this.byId.get(frame)?.get(id);
        if (child) walk(child);
      }
    };
    walk(around);
    return out;
  }
}

/** Reads what can be acted on in the page, in every frame. */
export async function read(page: Page): Promise<PageReading> {
  return new PageReading(await readFrames(page));
}

/** Reads the test id or id of an element, and whether it takes a secret. Throws STALE_REF when it is gone. */
export function identify(page: Page, element: ElementHandle): Promise<Identity> {
  return page.callOn<Identity>(element, IDENTITY);
}

/** An element with everything that helps to find it again. */
export interface Description extends Identity {
  role: string;
  name: string;
  path: string[];
  origin: string;
  /** Texts beside it that no other element with its role and name has beside it. Empty when it is the only one. */
  beside: Beside[];
  /** Others have its role and name, and nothing here tells it apart from them. */
  ambiguous: boolean;
  /** What the dialog around it says, when it is in one. */
  dialog?: string;
}

/**
 * Describes an element of a reading, or gives undefined when it is not one that can be acted on. Without a reading the one
 * of the last snapshot is used, in which the caller saw the element; the page is read again only if it is not in there.
 */
export async function describe(page: Page, handle: ElementHandle, reading?: PageReading): Promise<Description | undefined> {
  let known = reading ?? (page.lastFrames && new PageReading(page.lastFrames));
  if (!known?.at(handle)) known = await read(page);
  const element = known.at(handle);
  if (!element) return undefined;
  const identity = await identify(page, element);
  const { role, name, path, origin } = element;
  const others = known.alike(role, name, origin).filter((other) => other !== element);
  const taken = new Set(others.flatMap((other) => known.beside(other)).map((one) => `${one.where} ${one.text}`));
  const beside = others.length ? known.beside(element).filter((one) => !taken.has(`${one.where} ${one.text}`)) : [];
  const dialog = known.dialog(element);
  let ambiguous = others.some((other) => other.path.join("\n") === path.join("\n")) && !beside.length;
  if (ambiguous && identity.id !== undefined) {
    const ids = await Promise.all(others.map((other) => identify(page, other).catch(() => undefined)));
    ambiguous = ids.some((other) => other?.id === identity.id);
  }
  return { ...identity, role, name, path, origin, beside, ambiguous, ...(dialog === undefined ? {} : { dialog }) };
}

/** An element as it is to be found again; see find. */
export interface Wanted {
  role: string;
  name: string;
  id?: string;
  path: string[];
  origin: string;
  /** Must be beside it. Given when there were several alike. */
  beside?: Beside;
  /** Its name changes, so it goes by its id. */
  anyName?: boolean;
}

/** What find gives: the one element, or how many could be meant. */
export type Found = { kind: "one"; element: PageElement; sameId: boolean } | { kind: "none" } | { kind: "several"; count: number };

/**
 * Finds an element in a reading: exactly one or none, since a guess could press the wrong button. Role, name and origin
 * must fit. What then decides between several is the id, the parts of the page that they are in, and a text beside them.
 */
export async function find(page: Page, reading: PageReading, wanted: Wanted): Promise<Found> {
  const { role, name, origin, id, beside, anyName } = wanted;
  const same = anyName ? reading.elements.filter((element) => element.role === role && element.origin === origin) : reading.alike(role, name, origin);
  let left = beside ? same.filter((element) => reading.beside(element).some((one) => one.where === beside.where && one.text === beside.text)) : same;
  let withId: PageElement[] = [];
  if (id !== undefined && left.length) {
    const ids = await Promise.all(left.map((element) => identify(page, element).catch(() => undefined)));
    withId = left.filter((_, index) => ids[index]?.id === id);
    if (withId.length) left = withId;
  }
  // Without a name to go by, another id means another element.
  if ((anyName || !name) && !withId.length) return { kind: "none" };
  if (left.length > 1) {
    const around = left.filter((element) => element.path.join("\n") === wanted.path.join("\n"));
    if (around.length) left = around;
  }
  if (left.length === 1) return { kind: "one", element: left[0] as PageElement, sameId: id === undefined || withId.length > 0 };
  return left.length ? { kind: "several", count: left.length } : { kind: "none" };
}
