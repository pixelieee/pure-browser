// Actions: everything that can change a page. Each one is a prepare/dispatch pair run through act(), so each returns
// an ActionReport with observed effects or throws a WebhandError with an honest outcome.
import { existsSync } from "node:fs";
import { basename, resolve as resolvePath } from "node:path";
import type { ActionReport } from "@webhand/protocol";
import { type ActOptions, act } from "./act.js";
import { WebhandError } from "./errors.js";
import { clickEvents, keyEvents, parseChord } from "./input.js";
import type { ElementHandle, Page } from "./page.js";
import { EDIT_INFO, FOCUS_SELECT_ALL, HIT_POINT, READ_VALUE, SELECT_OPTION, SET_NATIVE_VALUE, SETTER_TYPES } from "./pagescripts.js";

/** An element argument: a ref from a snapshot or a CSS selector, optionally pinned to the snapshot's epoch. */
export interface TargetArgs {
  target: string;
  /** The epoch the ref was read in. When given and the page has moved on, the action fails with STALE_REF. */
  epoch?: string;
}

/** Turns "example.com" into "https://example.com/"; rejects what is not a URL. */
export function normalizeUrl(input: string): string {
  const text = input.trim();
  if (!text) throw new WebhandError("INVALID_INPUT", "The URL is empty.");
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text)
    ? text
    : /^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(text)
      ? `http://${text}`
      : `https://${text}`;
  try {
    return new URL(withScheme).href;
  } catch {
    throw new WebhandError("INVALID_INPUT", `"${input}" is not a URL.`);
  }
}

/** Navigates the page and waits for it to settle (default budget 10 s). */
export function navigate(page: Page, url: string, options: ActOptions = {}): Promise<ActionReport> {
  return act(
    page,
    {
      prepare: async () => normalizeUrl(url),
      dispatch: async (href, markDispatched) => {
        markDispatched();
        await page.navigate(href);
      },
    },
    { settleMs: 10_000, ...options },
  );
}

/** Goes back, forward, or reloads. */
export function history(page: Page, direction: "back" | "forward" | "reload", options: ActOptions = {}): Promise<ActionReport> {
  return act(
    page,
    {
      prepare: async () => {
        if (direction === "reload") return -1;
        const { currentIndex, entries } = await page.send<{ currentIndex: number; entries: { id: number }[] }>(
          page.sessionId,
          "Page.getNavigationHistory",
        );
        const entry = entries[currentIndex + (direction === "back" ? -1 : 1)];
        if (!entry) throw new WebhandError("INVALID_INPUT", `There is no page to go ${direction} to.`);
        return entry.id;
      },
      dispatch: async (entryId, markDispatched) => {
        markDispatched();
        if (entryId === -1) await page.send(page.sessionId, "Page.reload");
        else await page.send(page.sessionId, "Page.navigateToHistoryEntry", { entryId });
      },
    },
    { settleMs: 10_000, ...options },
  );
}

/** Scrolls an element into view and finds the top-level viewport point a click would hit. */
async function clickPoint(page: Page, element: ElementHandle): Promise<{ x: number; y: number }> {
  const inSelect = await page.callOn<boolean>(element, "function () { return this.tagName === 'OPTION' && !!this.closest('select'); }");
  if (inSelect)
    throw new WebhandError(
      "TARGET_NOT_INTERACTABLE",
      "This is an option of a native <select>; use `select <select-ref> <value>` instead of clicking it.",
    );
  await page.scrollIntoView(element);
  const point = await page.callOn<{ x: number; y: number }>(element, HIT_POINT);
  const origin = await page.frameOrigin(element.sessionId);
  return { x: point.x + origin.x, y: point.y + origin.y };
}

async function dispatchMouse(page: Page, events: Record<string, unknown>[]): Promise<void> {
  for (const event of events) {
    if (page.dialog) return; // The rest would be delivered after the dialog closes, out of context.
    await page.sendInput("Input.dispatchMouseEvent", event);
  }
}

async function dispatchKeys(page: Page, keys: string): Promise<void> {
  const chords = keys.trim().split(/\s+/).map(parseChord);
  for (const chord of chords) {
    for (const event of keyEvents(chord)) {
      if (page.dialog) return;
      await page.sendInput("Input.dispatchKeyEvent", event);
    }
  }
}

/** Options for click. */
export interface ClickArgs extends TargetArgs {
  button?: "left" | "right" | "middle";
  /** 2 for a double click. */
  clickCount?: number;
  /** Modifier chord held during the click, such as "Control" or "Shift". */
  modifiers?: string;
}

/** Clicks an element with real mouse input, after checking that nothing covers it. */
export function click(page: Page, args: ClickArgs, options: ActOptions = {}): Promise<ActionReport> {
  return act(
    page,
    {
      prepare: async () => {
        const modifiers = args.modifiers ? parseChord(`${args.modifiers}+a`).modifiers : 0;
        const point = await clickPoint(page, await page.resolve(args.target, args.epoch));
        return { point, modifiers };
      },
      dispatch: async ({ point, modifiers }, markDispatched) => {
        const events = clickEvents(point.x, point.y, { button: args.button ?? "left", clickCount: args.clickCount ?? 1, modifiers });
        const [move, ...rest] = events;
        if (move) await page.sendInput("Input.dispatchMouseEvent", move);
        markDispatched();
        await dispatchMouse(page, rest);
      },
    },
    options,
  );
}

/** Moves the mouse over an element. */
export function hover(page: Page, args: TargetArgs, options: ActOptions = {}): Promise<ActionReport> {
  return act(
    page,
    {
      prepare: async () => clickPoint(page, await page.resolve(args.target, args.epoch)),
      dispatch: async (point, markDispatched) => {
        markDispatched();
        await page.sendInput("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none" });
      },
    },
    { settleMs: 1000, ...options },
  );
}

interface EditInfo {
  kind: "input" | "textarea" | "contenteditable" | "select" | "none";
  type: string;
  disabled: boolean;
  readOnly: boolean;
  password: boolean;
}

/** The value a field holds after an edit, as read back from the page. */
export interface FillResult {
  value: string;
  /** True when the field is password-like and the value is masked. */
  masked: boolean;
  /** False when the page changed the text (input masks, max length, a framework rejecting it). */
  matches: boolean;
}

/** Replaces the content of a text field (input, textarea, contenteditable) and reads the value back. */
export function fill(page: Page, args: TargetArgs & { text: string }, options: ActOptions = {}): Promise<ActionReport> {
  return act(
    page,
    {
      prepare: async () => {
        const element = await page.resolve(args.target, args.epoch);
        const info = await page.callOn<EditInfo>(element, EDIT_INFO);
        if (info.kind === "select") throw new WebhandError("TARGET_NOT_EDITABLE", "The element is a <select>; use `select` to choose an option.");
        if (info.kind === "none")
          throw new WebhandError("TARGET_NOT_EDITABLE", "The element is not a text field. Fill an input, textarea or contenteditable element.");
        if (info.disabled || info.readOnly)
          throw new WebhandError("TARGET_NOT_INTERACTABLE", `The field is ${info.disabled ? "disabled" : "read-only"}.`);
        await page.scrollIntoView(element);
        return { element, info };
      },
      dispatch: async ({ element, info }, markDispatched) => {
        if (info.kind === "input" && SETTER_TYPES.includes(info.type)) {
          markDispatched();
          await page.untilDialog(page.callOn(element, SET_NATIVE_VALUE, [args.text]));
        } else {
          const focused = await page.callOn<boolean>(element, FOCUS_SELECT_ALL);
          if (!focused) throw new WebhandError("TARGET_NOT_INTERACTABLE", "The field did not take focus.");
          markDispatched();
          if (args.text === "") await dispatchKeys(page, "Delete");
          else await page.sendInput("Input.insertText", { text: args.text });
        }
        if (page.dialog) return undefined; // The field cannot be read while a dialog blocks the page.
        const read = await page.callOn<{ value: string; masked: boolean }>(element, READ_VALUE);
        const expected = info.kind === "contenteditable" ? args.text.trim() : args.text;
        const actual = info.kind === "contenteditable" ? read.value.trim() : read.value;
        const result: FillResult = {
          value: read.value,
          masked: read.masked,
          matches: read.masked ? read.value.length === args.text.length : actual === expected,
        };
        return result;
      },
    },
    options,
  );
}

/** Types text at the focus (or into a target after focusing it) without clearing what is there. */
export function type(page: Page, args: Partial<TargetArgs> & { text: string }, options: ActOptions = {}): Promise<ActionReport> {
  return act(
    page,
    {
      prepare: async () => {
        if (!args.target) return undefined;
        const element = await page.resolve(args.target, args.epoch);
        await page.scrollIntoView(element);
        return element;
      },
      dispatch: async (element, markDispatched) => {
        if (element) await page.callOn(element, "function () { this.focus({ preventScroll: true }); }");
        markDispatched();
        await page.sendInput("Input.insertText", { text: args.text });
      },
    },
    options,
  );
}

/** Presses key chords in order, such as "Enter" or "Control+a Backspace". Focuses a target first when given. */
export function press(page: Page, args: Partial<TargetArgs> & { keys: string }, options: ActOptions = {}): Promise<ActionReport> {
  return act(
    page,
    {
      prepare: async () => {
        args.keys.trim().split(/\s+/).forEach(parseChord);
        return args.target ? page.resolve(args.target, args.epoch) : undefined;
      },
      dispatch: async (element, markDispatched) => {
        if (element) await page.callOn(element, "function () { this.focus({ preventScroll: true }); }");
        markDispatched();
        await dispatchKeys(page, args.keys);
      },
    },
    options,
  );
}

/** Chooses an option of a native <select> by value or label. */
export function select(page: Page, args: TargetArgs & { value: string }, options: ActOptions = {}): Promise<ActionReport> {
  return act(
    page,
    {
      prepare: async () => {
        const element = await page.resolve(args.target, args.epoch);
        const info = await page.callOn<EditInfo>(element, EDIT_INFO);
        if (info.kind !== "select")
          throw new WebhandError(
            "TARGET_NOT_EDITABLE",
            "The element is not a native <select>. For a custom dropdown, click it and then click the option.",
          );
        if (info.disabled) throw new WebhandError("TARGET_NOT_INTERACTABLE", "The <select> is disabled.");
        return element;
      },
      dispatch: async (element, markDispatched) => {
        markDispatched();
        return page.untilDialog(page.callOn(element, SELECT_OPTION, [args.value]));
      },
    },
    options,
  );
}

const READ_CHECKED = `function () {
  const role = String(this.getAttribute('role') || '').toLowerCase();
  if (this.type === 'checkbox' || this.type === 'radio') return this.checked;
  if (['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'].includes(role)) return this.getAttribute('aria-checked') === 'true';
  return null;
}`;

/** Sets a checkbox, radio or switch to a state, clicking only when it differs. Idempotent. */
export function check(page: Page, args: TargetArgs & { checked: boolean }, options: ActOptions = {}): Promise<ActionReport> {
  return act(
    page,
    {
      prepare: async () => {
        const element = await page.resolve(args.target, args.epoch);
        const state = await page.callOn<boolean | null>(element, READ_CHECKED);
        if (state === null) throw new WebhandError("TARGET_NOT_EDITABLE", "The element is not a checkbox, radio or switch.");
        if (state === args.checked) return { element, point: undefined };
        return { element, point: await clickPoint(page, element) };
      },
      dispatch: async ({ element, point }, markDispatched) => {
        if (point) {
          markDispatched();
          await dispatchMouse(page, clickEvents(point.x, point.y));
        }
        if (page.dialog) return { checked: null, changed: point !== undefined };
        const now = await page.callOn<boolean | null>(element, READ_CHECKED);
        return { checked: now, changed: point !== undefined };
      },
    },
    options,
  );
}

/** What an <input type=file> holds after upload, read back from the page. */
export interface UploadResult {
  files: { name: string; size: number }[];
  /** Whether the input holds exactly the files given, by name. */
  matches: boolean;
}

const READ_FILES = `function () { return Array.from(this.files || []).map((file) => ({ name: file.name, size: file.size })); }`;

/**
 * Sets the files of an <input type=file> and reads back what it holds. Paths are resolved against the daemon's
 * working directory.
 */
export function upload(page: Page, args: TargetArgs & { files: string[] }, options: ActOptions = {}): Promise<ActionReport> {
  return act(
    page,
    {
      prepare: async () => {
        const files = args.files.map((file) => resolvePath(file));
        const missing = files.filter((file) => !existsSync(file));
        if (missing.length) throw new WebhandError("INVALID_INPUT", `File not found: ${missing.join(", ")}.`);
        const element = await page.resolve(args.target, args.epoch);
        const isFile = await page.callOn<boolean>(
          element,
          "function () { return String(this.tagName).toLowerCase() === 'input' && this.type === 'file'; }",
        );
        if (!isFile) throw new WebhandError("TARGET_NOT_EDITABLE", "The element is not an <input type=file>.");
        return { element, files };
      },
      dispatch: async ({ element, files }, markDispatched) => {
        markDispatched();
        await page.send(element.sessionId, "DOM.setFileInputFiles", { files, backendNodeId: element.backendNodeId });
        if (page.dialog) return undefined;
        const held = await page.callOn<{ name: string; size: number }[]>(element, READ_FILES);
        const names = files.map((file) => basename(file));
        const result: UploadResult = {
          files: held,
          matches: held.length === names.length && held.every((file, index) => file.name === names[index]),
        };
        return result;
      },
    },
    options,
  );
}

/** Scrolls the page, or the scrollable area under an element, with mouse-wheel input. */
export function scroll(
  page: Page,
  args: Partial<TargetArgs> & { direction: "up" | "down" | "left" | "right"; amount?: number },
  options: ActOptions = {},
): Promise<ActionReport> {
  return act(
    page,
    {
      prepare: async () => {
        if (args.target) return clickPoint(page, await page.resolve(args.target, args.epoch));
        const metrics = await page.send<{ cssVisualViewport: { clientWidth: number; clientHeight: number } }>(
          page.sessionId,
          "Page.getLayoutMetrics",
        );
        return { x: metrics.cssVisualViewport.clientWidth / 2, y: metrics.cssVisualViewport.clientHeight / 2 };
      },
      dispatch: async (point, markDispatched) => {
        const amount = args.amount ?? 600;
        const delta = { up: [0, -amount], down: [0, amount], left: [-amount, 0], right: [amount, 0] }[args.direction];
        markDispatched();
        await page.sendInput("Input.dispatchMouseEvent", { type: "mouseWheel", x: point.x, y: point.y, deltaX: delta[0], deltaY: delta[1] });
        return page.untilDialog(page.evaluate("({ x: Math.round(scrollX), y: Math.round(scrollY) })"));
      },
    },
    { settleMs: 1000, ...options },
  );
}

/** Accepts or dismisses the open JavaScript dialog. */
export function dialog(page: Page, args: { accept: boolean; text?: string }, options: ActOptions = {}): Promise<ActionReport> {
  return act(
    page,
    {
      prepare: async () => {
        if (!page.dialog) throw new WebhandError("INVALID_INPUT", "No dialog is open.");
        return page.dialog;
      },
      dispatch: async (open, markDispatched) => {
        markDispatched();
        await page.handleDialog(args.accept, args.text);
        await page.resumed();
        return { handled: open.type, accepted: args.accept };
      },
    },
    { ...options, allowDialog: true },
  );
}

/** Runs JavaScript in the page (an expression or statements; the last value is returned) and reports its effects. */
export function evaluate(page: Page, args: { script: string }, options: ActOptions = {}): Promise<ActionReport> {
  return act(
    page,
    {
      prepare: async () => args.script,
      dispatch: async (script, markDispatched) => {
        markDispatched();
        return page.untilDialog(page.evaluate(script));
      },
    },
    { settleMs: 1500, ...options },
  );
}
