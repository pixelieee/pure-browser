// The command registry: every pure-browser command, declared once. The CLI, the daemon and the MCP server all run
// these.
import { writeFile } from "node:fs/promises";
import type { ActionReport, ErrorInfo } from "@pure-browser/protocol";
import { type Page, PureBrowserError, actions, cancelled, observe, toErrorInfo } from "@pure-browser/driver";
import { type Asked, type How, type Verb, aim, recorded } from "@pure-browser/routines";
import type { Args, Param } from "./args.js";
import { type PageChanges, formatError, formatPage, formatReport, pageContent } from "./format.js";
import { type Limits, admitFile, admitScript, admitUrl } from "./limits.js";
import { ROUTINE } from "./routine/command.js";
import type { Session, Waits } from "./session.js";

/** What a command returns: text for a model, data for --json, and an optional image. */
export interface Output {
  text: string;
  data: unknown;
  image?: { data: string; mime: string };
  /** It did not get to its end, and the text says how far it came: a routine that stopped. */
  failed?: true;
}

/** One command. */
export interface Command {
  name: string;
  summary: string;
  params: Param[];
  /** Checks the arguments against what the caller may do, and returns them with full paths and addresses. Throws NOT_ALLOWED. */
  admit?: (args: Args, limits: Limits) => Args | Promise<Args>;
  /** What it waits for before it runs. Default "page". */
  waits?: (args: Args) => Waits;
  /** True when it can change a page, so that its outcome matters even to a caller that stopped waiting. */
  acts?: boolean;
  /** `signal` aborts when the caller stopped waiting. The page held for the command knows it already. `limits` are the caller's. */
  run(session: Session, args: Args, signal?: AbortSignal, limits?: Limits): Promise<Output>;
}

const PAGE: Param = { name: "page", type: "string", description: "Page id (p1, p2, ...). Default: the current page." };
const EPOCH: Param = {
  name: "epoch",
  type: "string",
  description: "Epoch the ref was read in; a stale ref then fails instead of hitting a new element.",
};
const TARGET: Param = {
  name: "target",
  type: "string",
  positional: true,
  required: true,
  description: "Element: a ref from snapshot (e12) or a CSS selector matching one element.",
};
const NO_DIFF: Param = {
  name: "diff",
  type: "boolean",
  description: "Report what changed on the page since the last snapshot (default on; --no-diff turns it off).",
};
const SETTLE: Param = { name: "settle", type: "number", description: "Most milliseconds to wait for the page to become quiet after the action." };

const str = (args: Args, name: string) => args[name] as string | undefined;
const num = (args: Args, name: string) => args[name] as number | undefined;

/**
 * Parts of the reports turned off through PURE_BROWSER_ABLATE, only for evaluation (packages/bench):
 * - "effects": actions answer a bare "ok", like a tool without outcome reports;
 * - "writes": reports keep everything but the state-changing requests, like a tool that shows the page after each
 *   action but not what was sent;
 * - "advice": write lines keep method, URL and status but not what a status may mean or what to do about it
 *   ("a gateway gave up, the server may still have applied it, check before retrying"), to tell the facts in a
 *   report from the advice.
 * The `network` command stays available either way.
 */
export function ablated(part: "effects" | "writes" | "advice", env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.PURE_BROWSER_ABLATE ?? "").split(",").includes(part);
}

/** True when actions answer a bare "ok" (see ablated). */
export function effectsAblated(env: NodeJS.ProcessEnv = process.env): boolean {
  return ablated("effects", env);
}

/** An error as an agent sees it, with the ablations applied. */
export function errorText(error: ErrorInfo): string {
  if (effectsAblated()) return formatError(error, true);
  const effects = error.effects && ablated("writes") ? { ...error.effects, writes: [] } : error.effects;
  return formatError(effects ? { ...error, effects } : error, false, !ablated("advice"));
}

/** The report as an agent sees it: without writes when they are ablated. */
function shown(report: ActionReport): ActionReport {
  return ablated("writes") ? { ...report, effects: { ...report.effects, writes: [] } } : report;
}

/** Runs an action and appends the visible page changes since the last snapshot, when the document is the same. */
async function reportAction(page: Page, args: Args, run: () => Promise<ActionReport>): Promise<Output> {
  const report = await run();
  if (effectsAblated()) return { text: "ok", data: report };
  let changes: PageChanges | undefined;
  if (args.diff !== false && page.lastSnapshot && !report.effects.navigation?.kind.startsWith("new") && !page.dialog && !page.closed) {
    changes = await observe.snapshot(page, { diff: true, maxLines: 60 }).then(
      (after) => after.changes,
      (error: unknown) => ({ unread: toErrorInfo(error).message }),
    );
  }
  return { text: formatReport(shown(report), changes, !ablated("advice")), data: changes ? { ...shown(report), changes } : shown(report) };
}

function actOptions(args: Args): { settleMs?: number } {
  const settle = num(args, "settle");
  return settle === undefined ? {} : { settleMs: settle };
}

/** What a command asks for, as a routine would repeat it. */
function askedFor(verb: Verb, args: Args, page: Page): Asked {
  const text = { text: str(args, "text") };
  const value = {
    fill: text,
    type: text,
    press: { text: str(args, "keys") },
    select: { text: str(args, "value") },
    upload: { text: (args.files as string[] | undefined)?.length === 1 ? (args.files as string[])[0] : undefined },
    scroll: { text: `${args.direction}${args.amount === undefined ? "" : ` ${args.amount}`}` },
    dialog: { text: str(args, "choice") },
    open: { text: str(args, "url") },
  }[verb as string]?.text;
  const how: How = {
    ...(args.double ? { double: true } : {}),
    ...(args.right ? { right: true } : {}),
    ...(str(args, "modifiers") ? { modifiers: str(args, "modifiers") as string } : {}),
  };
  const answer = str(args, "text");
  return {
    do: verb,
    ...(value === undefined ? {} : { value }),
    ...(Object.keys(how).length ? { how } : {}),
    ...(verb === "dialog" && page.dialog ? { dialog: { ...page.dialog, ...(answer === undefined ? {} : { answer }) } } : {}),
  };
}

/** Runs an action, and keeps it for a routine. */
async function doAction(session: Session, page: Page, verb: Verb, args: Args, run: () => Promise<ActionReport>): Promise<ActionReport> {
  const asked = askedFor(verb, args, page);
  return (await recorded(session.routines.records, page, asked, () => aim(page, asked, str(args, "target"), str(args, "epoch")), run)).report;
}

function action(name: Verb | "eval", summary: string, params: Param[], run: (page: Page, args: Args) => Promise<ActionReport>): Command {
  return {
    name,
    summary,
    params: [...params, PAGE, NO_DIFF, SETTLE],
    acts: true,
    run: async (session, args) => {
      const page = await session.page(str(args, "page"));
      return reportAction(page, args, () => (name === "eval" ? run(page, args) : doAction(session, page, name, args, () => run(page, args))));
    },
  };
}

/** Every command, in help order. */
export const COMMANDS: Command[] = [
  {
    name: "open",
    summary: "Open a URL in the current page, or in a new page with --new (also when no page is open yet).",
    params: [
      { name: "url", type: "string", positional: true, required: true, description: "URL; https:// is added when no scheme is given." },
      { name: "new", type: "boolean", description: "Open in a new page." },
      PAGE,
      SETTLE,
    ],
    waits: (args) => (args.new ? "session" : "page"),
    acts: true,
    admit: (args, limits) => ({ ...args, url: admitUrl(str(args, "url") as string, limits) }),
    run: async (session, args, signal) => {
      const browser = await session.browser();
      const go = (page: Page) => doAction(session, page, "open", args, () => actions.navigate(page, str(args, "url") as string, actOptions(args)));
      let report: ActionReport;
      if (args.new || browser.list().length === 0) {
        if (signal?.aborted) throw cancelled();
        const page = await browser.newPage();
        report = await page.exclusive(() => go(page), signal);
      } else report = await go(browser.page(str(args, "page")));
      if (effectsAblated()) return { text: "ok", data: report };
      return { text: `${formatReport(shown(report), undefined, !ablated("advice"))}\nnext: snapshot to see the page`, data: shown(report) };
    },
  },
  action("back", "Go back in history.", [], (page, args) => actions.history(page, "back", actOptions(args))),
  action("forward", "Go forward in history.", [], (page, args) => actions.history(page, "forward", actOptions(args))),
  action("reload", "Reload the page.", [], (page, args) => actions.history(page, "reload", actOptions(args))),
  {
    name: "snapshot",
    summary: "Accessibility snapshot of the page. Interactive elements carry refs (e12) for other commands.",
    params: [
      { name: "diff", type: "boolean", description: "Only the lines that changed since the previous snapshot." },
      { name: "find", type: "string", description: "Only lines containing this text (case-insensitive), e.g. --find search." },
      { name: "interactive", type: "boolean", description: "Only lines with a ref: what can be clicked, filled or selected." },
      { name: "max", type: "number", description: "Line budget (default 500)." },
      PAGE,
    ],
    run: async (session, args) => {
      const page = await session.page(str(args, "page"));
      const max = num(args, "max");
      const find = str(args, "find");
      const result = await observe.snapshot(page, {
        diff: args.diff === true,
        ...(find === undefined ? {} : { find }),
        ...(args.interactive === true ? { interactive: true } : {}),
        ...(max === undefined ? {} : { maxLines: max }),
      });
      return { text: observe.formatSnapshot(result, pageContent), data: result };
    },
  },
  action(
    "click",
    "Click an element with real mouse input. Fails without clicking when something covers it.",
    [
      TARGET,
      EPOCH,
      { name: "double", type: "boolean", description: "Double click." },
      { name: "right", type: "boolean", description: "Right click." },
      { name: "modifiers", type: "string", description: 'Keys held during the click, such as "Control" or "Shift+Alt".' },
    ],
    (page, args) => {
      const modifiers = str(args, "modifiers");
      const epoch = str(args, "epoch");
      return actions.click(
        page,
        {
          target: str(args, "target") as string,
          ...(epoch ? { epoch } : {}),
          button: args.right ? "right" : "left",
          clickCount: args.double ? 2 : 1,
          ...(modifiers ? { modifiers } : {}),
        },
        actOptions(args),
      );
    },
  ),
  action(
    "fill",
    "Replace the text of an input, textarea or contenteditable, and read the value back.",
    [
      TARGET,
      { name: "text", type: "string", positional: true, required: true, rest: true, description: "The new text. Empty string clears the field." },
      EPOCH,
    ],
    (page, args) => actions.fill(page, { target: str(args, "target") as string, text: str(args, "text") ?? "", ...epochOf(args) }, actOptions(args)),
  ),
  action(
    "type",
    "Type text at the focused element (or a --target), without clearing it.",
    [
      { name: "text", type: "string", positional: true, required: true, rest: true, description: "Text to type." },
      { ...TARGET, positional: false, required: false },
      EPOCH,
    ],
    (page, args) => actions.type(page, { text: str(args, "text") as string, ...targetOf(args) }, actOptions(args)),
  ),
  action(
    "press",
    'Press keys: "Enter", "Control+a Backspace", "Shift+Tab". Focuses a --target first when given.',
    [
      { name: "keys", type: "string", positional: true, required: true, rest: true, description: "Key chords separated by spaces." },
      { ...TARGET, positional: false, required: false },
      EPOCH,
    ],
    (page, args) => actions.press(page, { keys: str(args, "keys") as string, ...targetOf(args) }, actOptions(args)),
  ),
  action(
    "select",
    "Choose an option of a native <select> by value or visible label.",
    [TARGET, { name: "value", type: "string", positional: true, required: true, rest: true, description: "Option value or label." }, EPOCH],
    (page, args) =>
      actions.select(page, { target: str(args, "target") as string, value: str(args, "value") as string, ...epochOf(args) }, actOptions(args)),
  ),
  action("check", "Check a checkbox, radio or switch. Does nothing when it is already checked.", [TARGET, EPOCH], (page, args) =>
    actions.check(page, { target: str(args, "target") as string, checked: true, ...epochOf(args) }, actOptions(args)),
  ),
  action("uncheck", "Uncheck a checkbox or switch. Does nothing when it is already unchecked.", [TARGET, EPOCH], (page, args) =>
    actions.check(page, { target: str(args, "target") as string, checked: false, ...epochOf(args) }, actOptions(args)),
  ),
  action("hover", "Move the mouse over an element.", [TARGET, EPOCH], (page, args) =>
    actions.hover(page, { target: str(args, "target") as string, ...epochOf(args) }, actOptions(args)),
  ),
  {
    ...action(
      "upload",
      "Set the files of an <input type=file> (a file line in the snapshot) and read back the names and sizes it holds.",
      [TARGET, { name: "files", type: "strings", positional: true, required: true, description: "File paths, in the working folder." }, EPOCH],
      (page, args) =>
        actions.upload(page, { target: str(args, "target") as string, files: args.files as string[], ...epochOf(args) }, actOptions(args)),
    ),
    admit: async (args, limits) => ({ ...args, files: await Promise.all((args.files as string[]).map((file) => admitFile(file, limits))) }),
  },
  action(
    "scroll",
    "Scroll the page, or the area under a --target, with the mouse wheel.",
    [
      {
        name: "direction",
        type: "string",
        positional: true,
        required: true,
        enum: ["up", "down", "left", "right"],
        description: "up, down, left or right.",
      },
      { name: "amount", type: "number", description: "Pixels (default 600)." },
      { ...TARGET, positional: false, required: false },
      EPOCH,
    ],
    (page, args) => {
      const amount = num(args, "amount");
      return actions.scroll(
        page,
        { direction: str(args, "direction") as "up", ...(amount === undefined ? {} : { amount }), ...targetOf(args) },
        actOptions(args),
      );
    },
  ),
  action(
    "dialog",
    "Accept or dismiss the open alert, confirm or prompt.",
    [
      { name: "choice", type: "string", positional: true, required: true, enum: ["accept", "dismiss"], description: "accept or dismiss." },
      { name: "text", type: "string", description: "Answer for a prompt." },
    ],
    (page, args) => {
      const text = str(args, "text");
      return actions.dialog(page, { accept: args.choice === "accept", ...(text === undefined ? {} : { text }) }, actOptions(args));
    },
  ),
  {
    ...action(
      "eval",
      "Run JavaScript in the page; the value of the last expression is returned. Off unless PURE_BROWSER_ALLOW has eval.",
      [{ name: "script", type: "string", positional: true, required: true, rest: true, description: "JavaScript." }],
      (page, args) => actions.evaluate(page, { script: str(args, "script") as string }, actOptions(args)),
    ),
    admit: (args, limits) => {
      admitScript(limits);
      return args;
    },
  },
  {
    name: "text",
    summary: "Visible text of the page or of one element.",
    params: [
      { ...TARGET, positional: false, required: false },
      EPOCH,
      { name: "max", type: "number", description: "Character budget (default 20000)." },
      PAGE,
    ],
    run: async (session, args) => {
      const page = await session.page(str(args, "page"));
      const max = num(args, "max");
      const text = await observe.text(page, { ...targetOf(args), ...(max === undefined ? {} : { maxChars: max }) });
      return { text: text ? pageContent(text) : "no visible text", data: { text } };
    },
  },
  {
    name: "screenshot",
    summary: "Screenshot of the viewport, the full page or one element. Saved to --out, else returned as an image.",
    params: [
      { ...TARGET, positional: false, required: false },
      EPOCH,
      { name: "full", type: "boolean", description: "The whole page, not only the viewport." },
      { name: "out", type: "string", description: "File to write (.png or .jpg), in the working folder." },
      PAGE,
    ],
    admit: async (args, limits) => {
      const out = str(args, "out");
      if (out === undefined) return args;
      if (!/\.(png|jpe?g)$/i.test(out)) throw new PureBrowserError("INVALID_INPUT", "--out must end in .png or .jpg.");
      return { ...args, out: await admitFile(out, limits, true) };
    },
    run: async (session, args) => {
      const page = await session.page(str(args, "page"));
      const out = str(args, "out");
      const format = out && /\.jpe?g$/i.test(out) ? "jpeg" : "png";
      const shot = await observe.screenshot(page, { ...targetOf(args), fullPage: args.full === true, format });
      if (out) {
        await writeFile(out, Buffer.from(shot.data, "base64"));
        return { text: `saved ${out}`, data: { path: out, mime: shot.mime } };
      }
      return {
        text: `screenshot of ${page.id} (${shot.mime})`,
        data: { mime: shot.mime, bytes: Math.round((shot.data.length * 3) / 4) },
        image: shot,
      };
    },
  },
  {
    name: "wait",
    summary: "Wait until text appears (--text) or disappears (--gone), a selector is visible, the URL matches, or the page is idle.",
    params: [
      { name: "text", type: "string", description: "Text that must appear." },
      { name: "gone", type: "string", description: "Text that must disappear." },
      { name: "selector", type: "string", description: "CSS selector that must match a visible element." },
      { name: "url", type: "string", description: "Substring the URL must contain." },
      { name: "idle", type: "boolean", description: "Wait for the network to be quiet." },
      { name: "timeout", type: "number", description: "Milliseconds (default 10000)." },
      PAGE,
    ],
    run: async (session, args) => {
      const page = await session.page(str(args, "page"));
      const timeout = num(args, "timeout");
      const state = await observe.wait(page, {
        ...(str(args, "text") === undefined ? {} : { text: str(args, "text") }),
        ...(str(args, "gone") === undefined ? {} : { textGone: str(args, "gone") }),
        ...(str(args, "selector") === undefined ? {} : { selector: str(args, "selector") }),
        ...(str(args, "url") === undefined ? {} : { url: str(args, "url") }),
        ...(args.idle ? { idle: true } : {}),
        ...(timeout === undefined ? {} : { timeoutMs: timeout }),
      });
      return { text: `ok · ${formatPage(state)}`, data: state };
    },
  },
  {
    name: "network",
    summary: "Recent requests of the page. --writes lists only requests that can change server state.",
    params: [
      { name: "writes", type: "boolean", description: "Only non-GET/HEAD/OPTIONS requests." },
      { name: "filter", type: "string", description: "Substring of the URL." },
      { name: "limit", type: "number", description: "Most entries (default 50)." },
      PAGE,
    ],
    run: async (session, args) => {
      const page = await session.page(str(args, "page"));
      const limit = num(args, "limit");
      const filter = str(args, "filter");
      const items = observe.network(page, { writes: args.writes === true, ...(filter ? { filter } : {}), ...(limit === undefined ? {} : { limit }) });
      const text = items.length
        ? items
            .map((item) => `${item.id} ${item.method} ${item.url} -> ${item.state === "finished" ? (item.status ?? "?") : item.state} (${item.type})`)
            .join("\n")
        : "no requests";
      return { text, data: items };
    },
  },
  {
    name: "body",
    summary: "Response body of a finished request, by the id that network and write effects show.",
    params: [
      { name: "id", type: "string", positional: true, required: true, description: "Request id." },
      { name: "max", type: "number", description: "Character budget (default 50000)." },
      PAGE,
    ],
    run: async (session, args) => {
      const page = await session.page(str(args, "page"));
      const max = num(args, "max");
      const body = await observe.responseBody(page, { id: str(args, "id") as string, ...(max === undefined ? {} : { maxChars: max }) });
      return { text: `${pageContent(body.body)}${body.truncated ? "\n… truncated" : ""}`, data: body };
    },
  },
  ROUTINE,
  {
    name: "tabs",
    summary: "List the pages this session opened; * marks the current one.",
    params: [],
    waits: () => "none",
    run: async (session) => {
      const browser = await session.browser();
      const states = await Promise.all(browser.list().map((page) => page.state()));
      const text = states.length
        ? states.map((state) => `${state.pageId === browser.current ? "*" : " "} ${formatPage(state)}`).join("\n")
        : "no pages";
      return { text, data: { current: browser.current ?? null, pages: states } };
    },
  },
  {
    name: "tab",
    summary: "Make a page current.",
    params: [{ name: "id", type: "string", positional: true, required: true, description: "Page id." }],
    waits: () => "session",
    run: async (session, args) => {
      const page = (await session.browser()).select(str(args, "id") as string);
      const state = await page.state();
      return { text: `current: ${formatPage(state)}`, data: state };
    },
  },
  {
    name: "close",
    summary: "Close a page (default: the current one). A tab that was lent to the session stays open; the session lets go of it.",
    params: [{ name: "id", type: "string", positional: true, description: "Page id." }],
    waits: (args) => (args.id ? "none" : "session"),
    run: async (session, args) => {
      const browser = await session.browser();
      const id = str(args, "id") ?? browser.current;
      const closed = await browser.closePage(id);
      return {
        text: `${closed ? "closed" : "let go of"} ${id}${browser.current ? `; current: ${browser.current}` : "; no pages open"}`,
        data: { [closed ? "closed" : "released"]: id, current: browser.current ?? null },
      };
    },
  },
  {
    name: "status",
    summary: "Session, browser connection and pages.",
    params: [],
    waits: () => "none",
    run: async (session) => {
      const lines = [`session: ${session.name}`, `browser: ${session.describe ?? `not connected yet (${session.target.kind})`}`];
      if (session.connected) {
        const browser = await session.browser();
        lines.push(`pages: ${browser.list().length}${browser.current ? `, current ${browser.current}` : ""}`);
      }
      return {
        text: lines.join("\n"),
        data: { session: session.name, target: session.target.kind, connected: session.connected, describe: session.describe ?? null },
      };
    },
  },
];

function epochOf(args: Args): { epoch?: string } {
  const epoch = str(args, "epoch");
  return epoch ? { epoch } : {};
}

function targetOf(args: Args): { target?: string; epoch?: string } {
  const target = str(args, "target");
  return target ? { target, ...epochOf(args) } : {};
}

/** A command by name. Throws INVALID_INPUT for an unknown one. */
export function findCommand(name: string): Command {
  const command = COMMANDS.find((candidate) => candidate.name === name);
  if (!command) throw new PureBrowserError("INVALID_INPUT", `Unknown command "${name}". Run \`pure-browser help\`.`);
  return command;
}
