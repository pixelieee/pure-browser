// Does an action by its name, as the command of that name does it. For routines, whose steps are data.
import type { ActionReport } from "@pure-browser/protocol";
import { type ActOptions, type Page, actions } from "@pure-browser/driver";
import type { Asked } from "./record.js";

/** The direction and the pixels of a scroll in one text, and back: `down 600`. */
export const SCROLL = /^(up|down|left|right)(?: (\d+))?$/;

/** Runs one action on a page. `target` is a ref; a step that needs one has it. */
export function perform(page: Page, asked: Asked, target: string | undefined, options: ActOptions): Promise<ActionReport> {
  const { do: verb, value = "", how, dialog } = asked;
  const at = target === undefined ? {} : { target };
  const on = { target: target ?? "" };
  switch (verb) {
    case "open":
      return actions.navigate(page, value, options);
    case "back":
    case "forward":
    case "reload":
      return actions.history(page, verb, options);
    case "click":
      return actions.click(
        page,
        {
          ...on,
          button: how?.right ? "right" : "left",
          clickCount: how?.double ? 2 : 1,
          ...(how?.modifiers ? { modifiers: how.modifiers } : {}),
        },
        options,
      );
    case "fill":
      return actions.fill(page, { ...on, text: value }, options);
    case "type":
      return actions.type(page, { ...at, text: value }, options);
    case "press":
      return actions.press(page, { ...at, keys: value }, options);
    case "select":
      return actions.select(page, { ...on, value }, options);
    case "check":
    case "uncheck":
      return actions.check(page, { ...on, checked: verb === "check" }, options);
    case "hover":
      return actions.hover(page, on, options);
    case "upload":
      return actions.upload(page, { ...on, files: [value] }, options);
    case "scroll": {
      const [, direction = "down", amount] = SCROLL.exec(value) ?? [];
      return actions.scroll(page, { ...at, direction: direction as "down", ...(amount ? { amount: Number(amount) } : {}) }, options);
    }
    case "dialog":
      return actions.dialog(page, { accept: value === "accept", ...(dialog?.answer === undefined ? {} : { text: dialog.answer }) }, options);
  }
}
