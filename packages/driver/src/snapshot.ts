// Renders a Chrome accessibility tree as compact text for a model: one line per meaningful node, indented by depth,
// interactive nodes tagged with a ref. Pure: the page supplies the nodes, the ref allocator and child-frame subtrees.
//
//   - heading "Sign in" [level=1]
//   - textbox "Email" [ref=e3] [required] value="ada@example.com"
//   - button "Continue" [ref=e4]

/** The subset of a DevTools Accessibility.AXNode the renderer reads. */
export interface AXNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  properties?: { name: string; value: { value?: unknown } }[];
  childIds?: string[];
  parentId?: string;
  backendDOMNodeId?: number;
}

/** Rendering options. */
export interface RenderOptions {
  /** Stop after this many lines and say how many were left out. */
  maxLines: number;
  /** Ref allocator for a DOM node. */
  refFor(backendNodeId: number): string;
  /** Pre-rendered lines of the frame an <iframe> element hosts, keyed by the iframe's backend node id. */
  frames?: Map<number, string[]>;
}

/** Roles that get a ref: things a user acts on. */
const INTERACTIVE = new Set([
  "Date",
  "DateTime",
  "InputTime",
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "option",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "treeitem",
]);

/** Roles shown as structure. Anything not here and not interactive is hoisted: its children take its place. */
const STRUCTURE = new Set([
  "heading",
  "dialog",
  "alertdialog",
  "alert",
  "status",
  "log",
  "navigation",
  "main",
  "form",
  "search",
  "list",
  "listitem",
  "table",
  "row",
  "cell",
  "columnheader",
  "rowheader",
  "grid",
  "gridcell",
  "img",
  "image",
  "figure",
  "region",
  "banner",
  "contentinfo",
  "complementary",
  "tablist",
  "tabpanel",
  "menu",
  "menubar",
  "toolbar",
  "group",
  "article",
  "tree",
  "progressbar",
  "meter",
  "Iframe",
]);

/** Structure kept even without a name, because its boundary matters. */
const ALWAYS_KEEP = new Set([
  "dialog",
  "alertdialog",
  "alert",
  "form",
  "table",
  "list",
  "tablist",
  "menu",
  "menubar",
  "Iframe",
  "main",
  "navigation",
]);

/** Roles dropped with their subtree. */
const DROP = new Set(["InlineTextBox", "LineBreak", "ListMarker"]);

/** Date and time inputs: one field each; Chrome exposes their month/day/year parts as children, which are not shown. */
const DATE_ROLES = new Set(["Date", "DateTime", "InputTime", "date", "time"]);

const VALUE_ROLES = new Set([...DATE_ROLES, "textbox", "searchbox", "combobox", "slider", "spinbutton", "progressbar", "meter"]);

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const clean = (value: unknown) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
const quote = (text: string) => JSON.stringify(text);

function prop(node: AXNode, name: string): unknown {
  return node.properties?.find((p) => p.name === name)?.value.value;
}

/** The parts of a node that the snapshot shows, whitespace collapsed. */
export function readNode(node: AXNode): { role: string; name: string; prop(name: string): unknown } {
  return { role: clean(node.role?.value), name: clean(node.name?.value), prop: (name) => prop(node, name) };
}

/** Whether a node gets a ref: a thing a user acts on, or anything else with a name that takes the focus. */
export function isActionable(node: AXNode): boolean {
  const { role, name } = readNode(node);
  if (node.ignored || node.backendDOMNodeId === undefined) return false;
  return INTERACTIVE.has(role) || (prop(node, "focusable") === true && name !== "" && !STRUCTURE.has(role) && role !== "RootWebArea");
}

/** The bracketed state flags of a node, in a fixed order. */
function flags(node: AXNode, role: string): string[] {
  const out: string[] = [];
  const level = prop(node, "level");
  if (role === "heading" && level !== undefined) out.push(`[level=${level}]`);
  const checked = prop(node, "checked");
  if (checked === "true" || checked === true) out.push("[checked]");
  else if (checked === "mixed") out.push("[checked=mixed]");
  const pressed = prop(node, "pressed");
  if (pressed === "true" || pressed === true) out.push("[pressed]");
  if (prop(node, "selected") === true) out.push("[selected]");
  const expanded = prop(node, "expanded");
  if (expanded === true) out.push("[expanded]");
  else if (expanded === false) out.push("[collapsed]");
  if (prop(node, "disabled") === true) out.push("[disabled]");
  if (prop(node, "required") === true) out.push("[required]");
  const invalid = prop(node, "invalid");
  if (invalid !== undefined && invalid !== "false" && invalid !== false) out.push("[invalid]");
  if (prop(node, "readonly") === true && VALUE_ROLES.has(role)) out.push("[readonly]");
  if (prop(node, "focused") === true) out.push("[focused]");
  return out;
}

/** Renders the tree rooted at the first node. Returns the lines, already truncated to maxLines. */
export function renderAXTree(nodes: AXNode[], options: RenderOptions): string[] {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const root = nodes.find((node) => !node.parentId) ?? nodes[0];
  // Everything is rendered, then tidied, then cut: cutting first spent the budget on lines that tidying merges.
  const lines: string[] = [];
  const emit = (depth: number, text: string) => {
    lines.push(`${"  ".repeat(depth)}- ${text}`);
  };

  /** The visible text of a subtree, for deciding whether a child text line repeats its parent's name. */
  const textOf = (node: AXNode): string => {
    const role = clean(node.role?.value);
    if (role === "StaticText") return clean(node.name?.value);
    return (node.childIds ?? [])
      .map((id) => byId.get(id))
      .filter((child): child is AXNode => !!child)
      .map(textOf)
      .join(" ")
      .trim();
  };

  const walk = (node: AXNode, depth: number, parentName: string): void => {
    const role = clean(node.role?.value);
    if (DROP.has(role)) return;
    const children = (node.childIds ?? []).map((id) => byId.get(id)).filter((child): child is AXNode => !!child);
    if (role === "StaticText") {
      const text = clean(node.name?.value);
      if (text && text !== parentName) emit(depth, `text ${quote(clip(text, 200))}`);
      return;
    }
    const name = clean(node.name?.value);
    const interactive = !node.ignored && INTERACTIVE.has(role);
    const focusable = !node.ignored && prop(node, "focusable") === true && name !== "" && !STRUCTURE.has(role) && role !== "RootWebArea";
    const structural = !node.ignored && STRUCTURE.has(role) && (name !== "" || ALWAYS_KEEP.has(role) || role === "heading" || role === "img");
    if (!interactive && !focusable && !structural) {
      for (const child of children) walk(child, depth, parentName);
      return;
    }
    const value = clean(node.value?.value);
    // Chrome exposes <input type=file> as a button whose value is the chosen file ("No file chosen" before);
    // no other button has a value. Shown as "file" so an agent knows to use upload, with what it holds.
    const file = role === "button" && value !== "";
    const shown = role === "Iframe" ? "iframe" : DATE_ROLES.has(role) ? role.toLowerCase() : file ? "file" : role;
    const parts = [focusable && !interactive ? role || "generic" : shown];
    if (name) parts.push(quote(clip(name, 120)));
    if ((interactive || focusable) && node.backendDOMNodeId !== undefined) parts.push(`[ref=${options.refFor(node.backendDOMNodeId)}]`);
    parts.push(...flags(node, role));
    if ((VALUE_ROLES.has(role) || file) && value && value !== name) parts.push(`value=${quote(clip(value, 80))}`);
    // A native <select> (combobox over a MenuListPopup): its options go on the same line, without refs, since
    // they are chosen with `select` and their [selected] state repeats value=.
    const menu = role === "combobox" ? children.find((child) => clean(child.role?.value) === "MenuListPopup") : undefined;
    if (menu) {
      const options = (menu.childIds ?? [])
        .map((id) => byId.get(id))
        .filter((child): child is AXNode => !!child && clean(child.role?.value) === "option");
      const labels = options.slice(0, 25).map((option) => clean(option.name?.value));
      parts.push(`options=${JSON.stringify(labels)}${options.length > 25 ? ` (+${options.length - 25} more)` : ""}`);
      emit(depth, parts.join(" "));
      return;
    }
    emit(depth, parts.join(" "));
    // A text field's children are its content, already shown as value=.
    if (role === "textbox" || role === "searchbox" || DATE_ROLES.has(role)) return;
    if (role === "Iframe" && node.backendDOMNodeId !== undefined) {
      for (const line of options.frames?.get(node.backendDOMNodeId) ?? []) lines.push(`${"  ".repeat(depth + 1)}${line}`);
      return;
    }
    // A child whose whole text is the node's name adds nothing: "link "Docs"" does not need "text "Docs"".
    const ownText = name && textOf(node) === name ? name : "";
    for (const child of children) walk(child, depth + 1, ownText || name);
  };

  if (root) walk(root, 0, "");
  const tidied = tidy(lines);
  if (tidied.length <= options.maxLines) return tidied;
  const omitted = tidied.length - options.maxLines;
  return [...tidied.slice(0, options.maxLines), `- … ${omitted} more lines (raise --max, or snapshot a smaller part of the page)`];
}

const TEXT_LINE = /^(\s*)- text "(.*)"$/;
const NAME = /^\s*- [\w-]+ "(.*?)"/;

/**
 * Two clean-ups that cost nothing to read: a text line that only repeats the name of the next element at the same
 * depth (a <label> before its field) is dropped, and runs of text lines at the same depth are joined into one.
 */
export function tidy(lines: string[]): string[] {
  const out: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] as string;
    const text = TEXT_LINE.exec(line);
    if (!text) {
      out.push(line);
      continue;
    }
    const next = lines[index + 1];
    const indent = text[1] ?? "";
    if (next?.startsWith(`${indent}- `) && NAME.exec(next)?.[1] === text[2]) continue;
    const previous = out.at(-1);
    const joined = previous === undefined ? undefined : TEXT_LINE.exec(previous);
    if (joined && joined[1] === indent && (joined[2] ?? "").length + (text[2] ?? "").length < 300) {
      out[out.length - 1] = `${indent}- text "${joined[2]} ${text[2]}"`;
      continue;
    }
    out.push(line);
  }
  return out;
}

/** The comparison key of a snapshot line: content without indentation, the bullet, or focus (which moves on every action). */
const diffKey = (line: string) => line.trim().replace(/^- /, "").replace(" [focused]", "");

/**
 * Lines that appeared ("+ ...") and disappeared ("- ...") between two snapshots of one document, compared as
 * multisets so reordering alone is not reported. Focus changes are ignored.
 */
export function diffLines(before: string[], after: string[]): string[] {
  const count = (lines: string[]) => {
    const map = new Map<string, number>();
    for (const line of lines) map.set(diffKey(line), (map.get(diffKey(line)) ?? 0) + 1);
    return map;
  };
  const left = count(before);
  const right = count(after);
  const out: string[] = [];
  const pick = (lines: string[], mine: Map<string, number>, other: Map<string, number>, sign: string) => {
    const seen = new Map<string, number>();
    for (const line of lines) {
      const key = diffKey(line);
      const used = seen.get(key) ?? 0;
      if (used < (mine.get(key) ?? 0) - (other.get(key) ?? 0)) out.push(`${sign} ${key}`);
      seen.set(key, used + 1);
    }
  };
  pick(before, left, right, "-");
  pick(after, right, left, "+");
  return out;
}
