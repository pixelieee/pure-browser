// Native input: key chords and mouse clicks as Input.dispatch*Event parameter lists. Pure functions, no I/O.
import { PureBrowserError } from "./errors.js";

/** CDP modifier bits. */
export const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 } as const;

/** A modifier name. */
export type ModifierName = keyof typeof MODIFIERS;

/** A key plus a modifier bit mask, as parsed from "Control+Shift+K". */
export interface KeyChord {
  key: string;
  modifiers: number;
}

interface NamedKey {
  code: string;
  keyCode: number;
  text?: string;
}

const NAMED: Record<string, NamedKey> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9, text: "\t" },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  Insert: { code: "Insert", keyCode: 45 },
  Space: { code: "Space", keyCode: 32, text: " " },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
  ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, { code: `F${index + 1}`, keyCode: 112 + index }])),
};

const ALIASES: Record<string, string> = {
  Ctrl: "Control",
  Cmd: "Meta",
  Command: "Meta",
  Option: "Alt",
  Esc: "Escape",
  Return: "Enter",
  Del: "Delete",
};

/** Parses "Enter", "a", "Control+a", "Meta+Shift+z". Throws INVALID_INPUT for unknown keys or modifiers. */
export function parseChord(text: string): KeyChord {
  const parts = text === "+" ? ["+"] : text.split("+").map((part) => part.trim());
  const keyPart = parts.pop();
  if (!keyPart) throw new PureBrowserError("INVALID_INPUT", `Empty key: "${text}".`);
  let modifiers = 0;
  for (const raw of parts) {
    const name = (ALIASES[raw] ?? raw) as ModifierName;
    if (!Object.hasOwn(MODIFIERS, name)) throw new PureBrowserError("INVALID_INPUT", `Unknown modifier "${raw}". Use Alt, Control, Meta or Shift.`);
    modifiers |= MODIFIERS[name];
  }
  const key = ALIASES[keyPart] ?? keyPart;
  if (!Object.hasOwn(NAMED, key) && [...key].length !== 1) {
    throw new PureBrowserError(
      "INVALID_INPUT",
      `Unknown key "${keyPart}". Use a single character or a name such as Enter, Tab, Escape, ArrowDown, F5.`,
    );
  }
  return { key, modifiers };
}

/** Input.dispatchKeyEvent parameter lists for one chord: keyDown (with text when it types), then keyUp. */
export function keyEvents(chord: KeyChord): Record<string, unknown>[] {
  const shortcut = (chord.modifiers & (MODIFIERS.Alt | MODIFIERS.Control | MODIFIERS.Meta)) !== 0;
  const named = NAMED[chord.key];
  let base: { key: string; code: string; windowsVirtualKeyCode: number; text?: string };
  if (named) {
    base = {
      key: chord.key === "Space" ? " " : chord.key,
      code: named.code,
      windowsVirtualKeyCode: named.keyCode,
      ...(named.text ? { text: named.text } : {}),
    };
  } else {
    const char = chord.key;
    const shifted = (chord.modifiers & MODIFIERS.Shift) !== 0 && /^[a-z]$/.test(char) ? char.toUpperCase() : char;
    const upper = char.toUpperCase();
    const code = /^[A-Z]$/.test(upper) ? `Key${upper}` : /^[0-9]$/.test(char) ? `Digit${char}` : "";
    const keyCode = /^[A-Z0-9]$/.test(upper) ? upper.charCodeAt(0) : 0;
    base = { key: shifted, code, windowsVirtualKeyCode: keyCode, text: shifted };
  }
  const typed = !shortcut && base.text !== undefined;
  const down: Record<string, unknown> = {
    type: typed ? "keyDown" : "rawKeyDown",
    modifiers: chord.modifiers,
    key: base.key,
    code: base.code,
    windowsVirtualKeyCode: base.windowsVirtualKeyCode,
    nativeVirtualKeyCode: base.windowsVirtualKeyCode,
    ...(typed ? { text: base.text, unmodifiedText: base.text } : {}),
  };
  // macOS does not map Cmd+A to select-all for synthetic events; the editing command does it on every platform.
  if (shortcut && base.key.toLowerCase() === "a" && (chord.modifiers & (MODIFIERS.Control | MODIFIERS.Meta)) !== 0) down.commands = ["selectAll"];
  const up = {
    type: "keyUp",
    modifiers: chord.modifiers,
    key: base.key,
    code: base.code,
    windowsVirtualKeyCode: base.windowsVirtualKeyCode,
    nativeVirtualKeyCode: base.windowsVirtualKeyCode,
  };
  return [down, up];
}

/** Options for a click. */
export interface ClickOptions {
  button?: "left" | "right" | "middle";
  clickCount?: number;
  modifiers?: number;
}

/** Input.dispatchMouseEvent parameter lists for a click at viewport CSS pixels: move, press, release. */
export function clickEvents(x: number, y: number, options: ClickOptions = {}): Record<string, unknown>[] {
  const button = options.button ?? "left";
  const clickCount = options.clickCount ?? 1;
  const modifiers = options.modifiers ?? 0;
  const buttons = { left: 1, right: 2, middle: 4 }[button];
  return [
    { type: "mouseMoved", x, y, modifiers, button: "none", buttons: 0 },
    { type: "mousePressed", x, y, modifiers, button, buttons, clickCount },
    { type: "mouseReleased", x, y, modifiers, button, buttons: 0, clickCount },
  ];
}
