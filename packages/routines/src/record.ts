// The record of one action: what was asked, on which element, and what came of it. Routines are made from these, whether
// an agent did the action or the user showed it. They live in memory only, and hold nothing that was typed into a field
// for secrets.
import type { ActionReport } from "@pure-browser/protocol";
import { type ElementHandle, type Page, PureBrowserError, elements } from "@pure-browser/driver";
import { secretField } from "./secrets.js";

/** Everything that a routine can repeat. */
export const VERBS = [
  "open",
  "back",
  "forward",
  "reload",
  "click",
  "fill",
  "type",
  "press",
  "select",
  "check",
  "uncheck",
  "hover",
  "upload",
  "scroll",
  "dialog",
] as const;
/** The name of an action; the command of the same name does it. */
export type Verb = (typeof VERBS)[number];

/** How a click was done, other than with one press of the left button. */
export interface How {
  double?: true;
  right?: true;
  modifiers?: string;
}

/** An action as it was asked for, without its element. */
export interface Asked {
  do: Verb;
  /** The text, keys, option, file, address, scroll direction with its amount, or `accept` and `dismiss` for a dialog. */
  value?: string;
  how?: How;
  /** The dialog that is answered, with the text given to a prompt. */
  dialog?: { type: string; message: string; answer?: string };
}

/**
 * What became of an action: `ok` and `check` as its report began, else the outcome of its error.
 */
export type Result = "ok" | "check" | "not_applied" | "unknown";

/** One action, done or not. */
export interface ActionRecord extends Asked {
  /** Position in the session, from 1. */
  number: number;
  page: string;
  /** The origin of the page before the action; for `open` that of the address. */
  origin: string;
  element?: elements.Description;
  /** The user typed or chose the text in a lesson, and this parameter stands for it. `value` is then absent. */
  parameter?: string;
  /** Something that only the user can do, shown in a lesson; the rest then only says where. */
  user?: string;
  /** What the user wrote about this step in a lesson. */
  comment?: string;
  result: Result;
  /** It sent a request that changes something to its own site, which accepted it. */
  sends?: true;
  /** It sent a DELETE request. */
  deletes?: true;
  /** It led to a new document in the same page. */
  loads?: true;
}

/** The records of a session, the newest `limit` of them. */
export class Records {
  private readonly records: ActionRecord[] = [];
  private next = 1;
  constructor(private readonly limit = 200) {}

  add(record: Omit<ActionRecord, "number">): ActionRecord {
    const numbered = { number: this.next++, ...record };
    this.records.push(numbered);
    if (this.records.length > this.limit) this.records.shift();
    return numbered;
  }

  all(): readonly ActionRecord[] {
    return this.records;
  }
}

/** The origin of an address, or "null" when it has none. */
export function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "null";
  }
}

/** Whether two addresses belong together, as far as the last two parts of their hosts tell: api.shop.test and shop.test. */
function sameSite(one: string, other: string): boolean {
  const [a, b] = [one, other].map((url) => (URL.canParse(url) ? new URL(url).hostname.split(".").slice(-2).join(".") : ""));
  return a !== "" && a === b;
}

/** What an action caused, as far as a routine expects it again. `url` is the page's before the action. */
export function caused(effects: ActionReport["effects"], url: string): Pick<ActionRecord, "sends" | "deletes" | "loads"> {
  const own = effects.writes.filter((write) => !write.beacon && sameSite(write.url, url));
  return {
    ...(own.some((write) => write.state === "finished" && (write.status ?? 0) < 400) ? { sends: true as const } : {}),
    ...(own.some((write) => write.method === "DELETE") ? { deletes: true as const } : {}),
    ...(effects.navigation?.kind === "new_document" ? { loads: true as const } : {}),
  };
}

/** Whether the text given to a dialog must not be kept, by what the dialog asks for. */
export const secretAnswer = (dialog: Asked["dialog"]): boolean => dialog?.type === "prompt" && secretField(dialog.message);

/** Whether nothing of this may be kept: a password, a code or a card. */
export const isSecret = (element: elements.Description | undefined): boolean => !!element && (element.secret || secretField(element.name));

/** Keys that say nothing about what is in the field that they are pressed in. */
const PLAIN_KEYS = /^(Enter|Tab|Shift\+Tab|Escape)$/;

/** Runs an action and records it. `find` gives the element it is meant for; its failure is left to the action to report. */
export async function recorded(
  records: Records,
  page: Page,
  asked: Asked,
  find: () => Promise<elements.Description | undefined>,
  run: () => Promise<ActionReport>,
): Promise<{ report: ActionReport; record: ActionRecord }> {
  // The page does not answer while a dialog is open.
  const element = page.dialog || page.closed ? undefined : await find().catch(() => undefined);
  const { value, ...rest } = asked;
  if (rest.dialog && secretAnswer(rest.dialog)) rest.dialog = { type: rest.dialog.type, message: rest.dialog.message };
  const secret = isSecret(element) && !(asked.do === "press" && PLAIN_KEYS.test(value ?? ""));
  const before = {
    ...rest,
    ...(value === undefined || secret ? {} : { value }),
    page: page.id,
    origin: originOf(asked.do === "open" ? (value ?? "") : page.url),
    ...(element ? { element } : {}),
  };
  const { url } = page;
  try {
    const report = await run();
    const { effects, warning } = report;
    return { report, record: records.add({ ...before, result: warning ? "check" : "ok", ...caused(effects, asked.do === "open" ? page.url : url) }) };
  } catch (error) {
    records.add({ ...before, result: error instanceof PureBrowserError && error.outcome === "not_applied" ? "not_applied" : "unknown" });
    throw error;
  }
}

/** Describes what an action is aimed at: its target, or what has the focus when it needs none. */
export async function aim(page: Page, asked: Asked, target: string | undefined, epoch?: string): Promise<elements.Description | undefined> {
  let handle: ElementHandle | undefined;
  if (target !== undefined) handle = await page.resolve(target, epoch);
  else if (asked.do === "type" || asked.do === "press") handle = await page.focused();
  return handle && elements.describe(page, handle);
}
